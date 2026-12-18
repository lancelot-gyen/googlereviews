// Vercel Serverless Function
// POST /api/ai-labels
// Body: { brand: string, texts: string[] }（最多 AI_LABEL_BATCH 則，同一品牌）
// 用 Gemini 把每則評論／問卷意見歸納成「肯定的點」與「問題／建議」短語，
// 結果寫入 ai_text_labels 快取，回傳 { results: [{ hash, pros, cons }] }

import { createHash } from 'node:crypto'
import { AI_LABEL_VERSION, AI_LABEL_BATCH, AI_LABEL_MAX_CHARS, aiLabelKey } from '../shared/aiLabels.js'

const PROMPT = `你是餐飲品牌的顧客意見分析助手。以下是同一品牌顧客的 Google 評論或問卷意見（「品牌」為餐廳品牌；「內容」為 JSON 陣列，i 為編號，t 為內容）。
請逐則歸納「顧客肯定的點」(p) 與「顧客不滿或建議改善的點」(c)。

規則：
1. 每個標籤是 3～8 個字的繁體中文短語，格式為「對象＋評價」，例如：鰻魚好吃、服務親切、出餐太慢、和牛品質不佳、白飯乾硬。
2. 意思相同時，一律使用下方「標準標籤」的寫法。提到具體品項時用「品項＋評價」（例如「鰻魚太鹹」而不是「口味太鹹」）；品項用通稱（鰻魚、和牛、白飯、湯、小菜、甜點、春捲、炸物、生魚片、拉麵、牛排⋯），不要用菜單全名。
3. 「希望／建議／可以再⋯」的句子屬於 c，改寫成問題本身，例如「希望多些蔬菜」→「蔬菜選項少」、「湯可以再熱一點」→「餐點不夠熱」。
4. 籠統說食物好吃（好吃、美味、餐點很棒）時，依「品牌」的主餐寫成「主餐＋好吃」，例如四代目菊川、天鰻 →「鰻魚好吃」，一幻拉麵 →「拉麵好吃」，bhc CHICKEN →「炸雞好吃」；籠統說不好吃 →「主餐＋品質不佳」。真的無法判斷主餐時才用「餐點好吃」「品質不佳」。
   完全沒提到吃的籠統稱讚（讚、很棒、推、滿意）→「整體滿意」。
5. 沒有實質內容（無、沒有、謝謝、N、表情符號、亂碼、「沒點新品」）→ p、c 都給空陣列。
6. 不要寫出人名、電話或任何個人資料；稱讚某位員工 →「服務親切」或「服務貼心主動」，抱怨某位員工 →「服務態度差」。
7. 每則 p、c 各最多 4 個，只寫內容裡真的有提到的，不要推測。
8. 外語內容也用繁體中文標籤。
9. 統一寫法：程度一律用「太」（太鹹、太甜、太油、太淡）；份量用「X份量太少」；乾、柴、硬用「X乾硬」；焦用「X烤焦」；溫度不夠一律「餐點不夠熱」；腥味用「X有腥味」；品項本身不好用「X品質不佳」（湯品、甜點、炸物、小菜用「X不佳」）。

標準標籤：
肯定：主餐好吃（例：鰻魚好吃、拉麵好吃）、餐點好吃（無法判斷主餐時）、整體滿意、外酥內嫩、炭火香氣、食材新鮮、份量足、物超所值、優惠划算、服務親切、服務貼心主動、講解用心、出餐快、環境舒適、座位寬敞、推薦再訪、媲美日本、白飯小菜可續、甜點好吃、兒童友善、可看師傅現烤、品質穩定
問題：服務態度差、服務人員不主動、餐點介紹不足、人手不足、出餐太慢、漏單送錯、結帳人員態度差、份量太少、價格偏高、CP值低、口味太鹹、餐點不夠熱、品質不穩定、品質下降、食材不新鮮、魚刺多、白飯乾硬、小菜單調、湯品不佳、甜點不佳、炸物太油、炸物油耗味、蔬菜選項少、套餐選擇少、飲料選擇少、食材售完、環境吵雜、座位擁擠、冷氣太冷、冷氣不夠涼、環境異味、廁所異味、環境不乾淨、衛生問題、優惠使用限制多、訂位問題、點餐系統問題

回傳 JSON 陣列，每則一個物件 {"i": 編號, "p": [...], "c": [...]}，每個編號都要回傳。`

const SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      i: { type: 'INTEGER' },
      p: { type: 'ARRAY', items: { type: 'STRING' } },
      c: { type: 'ARRAY', items: { type: 'STRING' } },
    },
    required: ['i', 'p', 'c'],
  },
}

export const hashKey = key => createHash('sha256').update(key, 'utf8').digest('hex')

function cleanLabels(list) {
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const s = String(raw ?? '').replace(/[\s「」『』"'。，,、.!！]/g, '')
    if (s.length < 2 || s.length > 12 || /\d{4,}/.test(s)) continue
    if (!out.includes(s)) out.push(s)
    if (out.length >= 4) break
  }
  return out
}

async function callGemini(apiKey, model, brand, texts, withThinking) {
  const body = {
    systemInstruction: { parts: [{ text: PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: `品牌：${brand || '（未知）'}\n內容：${JSON.stringify(texts.map((t, i) => ({ i, t })))}` }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: SCHEMA,
      ...(withThinking ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
    },
  }
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  return { ok: r.ok, status: r.status, data }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' })

  // 只接受本站頁面呼叫
  const origin = req.headers.origin
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'Forbidden' })

  const apiKey = process.env.GEMINI_API_KEY
  const model  = process.env.GEMINI_MODEL || 'gemini-3.6-flash'
  if (!apiKey) return res.status(500).json({ error: '伺服器未設定 GEMINI_API_KEY', code: 'NO_KEY' })

  const brand = String(req.body?.brand ?? '').trim().slice(0, 60)
  const raw = req.body?.texts
  if (!Array.isArray(raw) || !raw.length || raw.length > AI_LABEL_BATCH) {
    return res.status(400).json({ error: `texts 需為 1～${AI_LABEL_BATCH} 則的陣列` })
  }
  const texts = raw.map(t => String(t ?? '').trim().slice(0, AI_LABEL_MAX_CHARS))
  if (texts.some(t => !t)) return res.status(400).json({ error: 'texts 不可有空字串' })

  // 呼叫 Gemini（若模型不支援 thinkingConfig 就拿掉重試一次）
  let resp
  try {
    resp = await callGemini(apiKey, model, brand, texts, true)
    if (!resp.ok && resp.status === 400 && /thinking/i.test(JSON.stringify(resp.data))) {
      resp = await callGemini(apiKey, model, brand, texts, false)
    }
  } catch (err) {
    return res.status(502).json({ error: '呼叫 Gemini 失敗', detail: err.message })
  }
  if (!resp.ok) {
    return res.status(502).json({ error: `Gemini 回應錯誤（HTTP ${resp.status}）`, detail: resp.data?.error?.message })
  }

  let parsed
  try {
    const text = resp.data?.candidates?.[0]?.content?.parts?.map(p => p.text ?? '').join('') ?? ''
    parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''))
    if (!Array.isArray(parsed)) throw new Error('not array')
  } catch {
    return res.status(502).json({ error: 'Gemini 回傳格式無法解析' })
  }

  const byIndex = new Map(parsed.map(o => [Number(o?.i), o]))
  const results = texts.map((t, i) => {
    const o = byIndex.get(i)
    return { hash: hashKey(aiLabelKey(brand, t)), pros: cleanLabels(o?.p), cons: cleanLabels(o?.c), missing: !o }
  })

  // 寫入快取（漏回的不寫，下次重試）；失敗不影響回傳
  const rows = results.filter(r => !r.missing).map(r => ({
    text_hash: r.hash, prompt_version: AI_LABEL_VERSION, pros: r.pros, cons: r.cons, model,
  }))
  const sbUrl = process.env.VITE_SUPABASE_URL
  const sbKey = process.env.VITE_SUPABASE_ANON_KEY
  if (rows.length && sbUrl && sbKey) {
    try {
      await fetch(`${sbUrl}/rest/v1/ai_text_labels?on_conflict=text_hash,prompt_version`, {
        method: 'POST',
        headers: {
          apikey: sbKey, Authorization: `Bearer ${sbKey}`, 'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(rows),
      })
    } catch { /* 快取失敗不影響結果 */ }
  }

  return res.status(200).json({ model, results: results.map(({ hash, pros, cons, missing }) => (missing ? { hash, missing } : { hash, pros, cons })) })
}
