// 評論 AI 標籤：先查 ai_text_labels 快取，沒有的才送 /api/ai-labels 給 Gemini 歸納
import { apiPost } from './api.js'
import { supabase } from './supabase.js'
import { AI_LABEL_VERSION, AI_LABEL_BATCH, AI_LABEL_MAX_CHARS, aiLabelKey } from '../../shared/aiLabels.js'
import { normalizeLabels } from './labelNormalize.js'

const CONCURRENCY = 4
const LOOKUP_CHUNK = 100
const LOOKUP_CONCURRENCY = 8

export const normalizeText = text => String(text ?? '').trim().slice(0, AI_LABEL_MAX_CHARS)

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

export class AiLabelError extends Error {
  constructor(message, code) { super(message); this.code = code }
}

// entries: [{ brand, text }]（text 已 normalizeText）→ { labels: Map(aiLabelKey → { pros, cons }), failed, total }
// 回傳的標籤已做同義詞合併；onProgress(done, total)：done 含快取命中的數量
export async function labelTexts(entries, onProgress = () => {}) {
  const byKey = new Map()
  for (const e of entries) if (e.text) byKey.set(aiLabelKey(e.brand, e.text), { brand: e.brand ?? '', text: e.text })
  const keys = [...byKey.keys()]
  const hashes = await Promise.all(keys.map(sha256))
  const keyByHash = new Map(keys.map((k, i) => [hashes[i], k]))
  const result = new Map()

  // 1. 快取（每次查 100 筆，同時發 LOOKUP_CONCURRENCY 個查詢）
  const chunks = []
  for (let i = 0; i < hashes.length; i += LOOKUP_CHUNK) chunks.push(hashes.slice(i, i + LOOKUP_CHUNK))
  const lookup = async chunk => {
    const { data, error } = await supabase.from('ai_text_labels')
      .select('text_hash, pros, cons')
      .eq('prompt_version', AI_LABEL_VERSION)
      .in('text_hash', chunk)
    if (error) {
      if (/ai_text_labels/.test(error.message)) throw new AiLabelError('資料庫尚未建立 AI 標籤表，請先執行 supabase_migration_v12.sql', 'NO_TABLE')
      throw error
    }
    for (const r of data) result.set(keyByHash.get(r.text_hash), normalizeLabels(r))
  }
  let nextChunk = 0
  const lookupWorker = async () => { while (nextChunk < chunks.length) await lookup(chunks[nextChunk++]) }
  await Promise.all(Array.from({ length: Math.min(LOOKUP_CONCURRENCY, chunks.length) }, lookupWorker))

  const total = keys.length
  onProgress(result.size, total)

  // 2. 沒有快取的送 AI（同一批只放同一品牌）
  const pendingByBrand = new Map()
  for (const k of keys) {
    if (result.has(k)) continue
    const { brand } = byKey.get(k)
    if (!pendingByBrand.has(brand)) pendingByBrand.set(brand, [])
    pendingByBrand.get(brand).push(k)
  }
  const batches = []
  for (const list of pendingByBrand.values())
    for (let i = 0; i < list.length; i += AI_LABEL_BATCH) batches.push(list.slice(i, i + AI_LABEL_BATCH))

  let failed = 0
  let fatal = null
  const callApi = async batch => {
    const r = await apiPost('/api/ai-labels', { brand: byKey.get(batch[0]).brand, texts: batch.map(k => byKey.get(k).text) })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      if (data.code === 'UNAUTHORIZED') throw new AiLabelError('登入已過期，請重新整理頁面後再試', 'UNAUTHORIZED')
      if (data.code === 'NO_KEY') throw new AiLabelError('AI 服務尚未設定金鑰（Vercel 環境變數 GEMINI_API_KEY）', 'NO_KEY')
      throw new Error(data.error || `HTTP ${r.status}`)
    }
    return data.results
  }

  let next = 0
  const worker = async () => {
    while (!fatal && next < batches.length) {
      const batch = batches[next++]
      let results = null
      for (let attempt = 0; attempt < 2 && !results; attempt++) {
        try { results = await callApi(batch) }
        catch (e) { if (e instanceof AiLabelError) { fatal = e; return } }
      }
      if (!results) { failed += batch.length; continue }
      results.forEach((r, i) => {
        if (r.missing) failed++
        else result.set(batch[i], normalizeLabels(r))
      })
      onProgress(result.size, total)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker))
  if (fatal) throw fatal

  return { labels: result, failed, total }
}

// items: [{ ai: { pros, cons } }] → [{ word, count }]
export function countLabels(items, kind) {
  const counts = new Map()
  for (const i of items) for (const w of i.ai?.[kind] ?? []) counts.set(w, (counts.get(w) ?? 0) + 1)
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([word, count]) => ({ word, count }))
}
