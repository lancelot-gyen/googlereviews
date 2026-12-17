// Ocard 問卷匯入：在瀏覽器內解析 Excel，只取分析需要的欄位。
// 個資欄位（手機、名稱、生日、會員卡號、會員等級、性別、最佳服務人員）完全不讀取；
// 意見文字中的手機號碼、電話、email 會遮蔽後才送出。

// 依表頭文字辨識欄位（不依欄位順序，問卷改版也能對上）
// 同一題若因改版出現兩欄，取有值的那一欄
const FIELDS = {
  ocard_store:      h => h === '填寫店別',
  sent_at:          h => h === '發送時間',
  completed_at:     h => h === '完成填寫時間',
  source:           h => h === '問卷來源',
  age_group:        h => /^\d+\.\s*年齡/.test(h),
  visit_count:      h => /^\d+\..*第幾次/.test(h),
  visit_reason:     h => /^\d+\..*原因/.test(h),
  score_taste:      h => /^\d+\..*口味/.test(h),
  score_env:        h => /^\d+\..*(整潔|環境)/.test(h),
  score_service:    h => /^\d+\..*人員服務/.test(h),
  score_speed:      h => /^\d+\..*出餐速度/.test(h),
  score_atmosphere: h => /^\d+\..*氣氛/.test(h),
  comment:          h => /^\d+\..*寶貴意見/.test(h),
  new_item_comment: h => /^\d+\..*期間限定/.test(h),
}
const REQUIRED = ['ocard_store', 'completed_at', 'score_taste']
const SCORE_KEYS = ['score_taste', 'score_env', 'score_service', 'score_speed', 'score_atmosphere']
export const SCORE_LABELS = { score_taste: '口味', score_env: '環境', score_service: '服務', score_speed: '出餐速度', score_atmosphere: '氣氛' }

export function maskPersonalInfo(text) {
  return String(text ?? '')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '＊＊＊')
    .replace(/(\+?886[\s-]?|0)9\d{2}[\s-]?\d{3}[\s-]?\d{3}/g, '＊＊＊')
    .replace(/\(?0\d{1,2}\)?[\s-]?\d{3,4}[\s-]?\d{4}/g, '＊＊＊')
    .trim()
}

function toText(v) {
  if (v == null) return ''
  if (v instanceof Date) {
    const p = n => String(n).padStart(2, '0')
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())} ${p(v.getHours())}:${p(v.getMinutes())}:${p(v.getSeconds())}`
  }
  return String(v).trim()
}

function toTimestamp(v) {
  const t = toText(v).replace(/\//g, '-')
  const m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/)
  if (!m) return null
  const p = n => String(n ?? 0).padStart(2, '0')
  return `${m[1]}-${p(m[2])}-${p(m[3])} ${p(m[4])}:${p(m[5])}:${p(m[6])}`
}

function toScore(v) {
  const n = parseInt(toText(v).replace(/\D/g, ''), 10)
  return n >= 1 && n <= 5 ? n : null
}

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// file → { records, stats }
export async function parseOcardFile(file) {
  const XLSX = await import('xlsx')
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' })

  const headerIdx = rows.findIndex(r => r.some(c => toText(c) === '填寫店別'))
  if (headerIdx < 0) throw new Error('找不到「填寫店別」欄位，請確認是 Ocard 問卷明細匯出檔')
  const header = rows[headerIdx].map(toText)

  // 每個欄位對應到的欄號（可能多欄）；只有這些欄會被讀取
  const colsOf = {}
  for (const [key, test] of Object.entries(FIELDS)) {
    colsOf[key] = header.map((h, i) => (test(h) ? i : -1)).filter(i => i >= 0)
  }
  const missing = REQUIRED.filter(k => !colsOf[k].length)
  if (missing.length) throw new Error('檔案缺少必要欄位：' + missing.join('、'))

  const pick = (row, key) => {
    for (const i of colsOf[key]) {
      const v = toText(row[i])
      if (v) return row[i]
    }
    return ''
  }

  const records = []
  let total = 0, incomplete = 0
  for (const row of rows.slice(headerIdx + 1)) {
    if (!row.some(c => toText(c))) continue
    total++
    const completed = toTimestamp(pick(row, 'completed_at'))
    const store = toText(pick(row, 'ocard_store'))
    if (!completed || !store) { incomplete++; continue }

    const rec = {
      ocard_store:      store,
      completed_at:     completed,
      sent_at:          toTimestamp(pick(row, 'sent_at')),
      source:           toText(pick(row, 'source')) || null,
      age_group:        toText(pick(row, 'age_group')) || null,
      visit_count:      toText(pick(row, 'visit_count')) || null,
      visit_reason:     toText(pick(row, 'visit_reason')) || null,
      comment:          maskPersonalInfo(pick(row, 'comment')) || null,
      new_item_comment: maskPersonalInfo(pick(row, 'new_item_comment')) || null,
    }
    for (const k of SCORE_KEYS) rec[k] = toScore(pick(row, k))

    // 去重用的指紋：只用店別、時間與答案內容，不含任何個資
    rec.survey_hash = await sha256(JSON.stringify([
      rec.ocard_store, rec.sent_at, rec.completed_at, rec.source, rec.age_group, rec.visit_count, rec.visit_reason,
      ...SCORE_KEYS.map(k => rec[k]), rec.comment, rec.new_item_comment,
    ]))
    records.push(rec)
  }

  // 同一檔案內完全相同的列只留一筆
  const unique = [...new Map(records.map(r => [r.survey_hash, r])).values()]
  const dates = unique.map(r => r.completed_at).sort()
  const byStore = {}
  for (const r of unique) byStore[r.ocard_store] = (byStore[r.ocard_store] ?? 0) + 1

  return {
    records: unique,
    stats: { total, incomplete, valid: unique.length, dateFrom: dates[0]?.slice(0, 10), dateTo: dates.at(-1)?.slice(0, 10), byStore },
  }
}

// 問卷好評／差評：任一項低於門檻即為差評；沒有任何分數則不分類
export function surveySentiment(rec, threshold) {
  const scores = SCORE_KEYS.map(k => rec[k]).filter(v => v != null)
  if (!scores.length) return null
  return Math.min(...scores) >= threshold ? 'good' : 'bad'
}

export { SCORE_KEYS }
