import { supabase } from '../lib/supabase.js'
import { getAccessibleStores, hasGlobalAccess } from '../lib/auth.js'
import { toast } from '../lib/toast.js'
import { isMeaningfulText } from '../lib/textAnalysis.js'
import { labelTexts, countLabels, normalizeText, AiLabelError } from '../lib/aiLabels.js'
import { aiLabelKey } from '../../shared/aiLabels.js'
import { parseOcardFile, surveySentiment, SCORE_KEYS, SCORE_LABELS } from '../lib/ocardImport.js'

const STAR_MAP  = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 }
const PAGE_SIZE = 50
const FETCH_CHUNK = 1000

export async function renderAnalysis(container, user, roleInfo) {
  const canImport = hasGlobalAccess(roleInfo)

  container.innerHTML = `
    <div class="page-header">
      <h2>🔍 評論分析</h2>
      <div class="d-flex gap-2 no-print">
        ${canImport ? '<button class="btn btn-secondary btn-sm" id="btn-ocard-import">📥 匯入 Ocard 問卷</button>' : ''}
        <button class="btn btn-secondary btn-sm" id="btn-export-xlsx" disabled>📊 下載 Excel</button>
        <button class="btn btn-secondary btn-sm" id="btn-export-pdf" disabled>📄 下載 PDF</button>
      </div>
    </div>
    <div class="page-content">
      <div class="loading"><div class="spinner"></div> 載入中…</div>
    </div>
  `

  const scope = await getAccessibleStores(roleInfo)
  const { stores, brands } = scope
  const brandById = Object.fromEntries(brands.map(b => [b.id, b]))

  // Ocard 店名 ↔ 門店代碼（資料表尚未建立時視為沒有問卷）
  let ocardMap = []
  {
    const { data, error } = await supabase.from('ocard_store_map').select('ocard_store, location_id')
    if (!error) ocardMap = data ?? []
  }

  const storeOptionsHtml = brandId =>
    '<option value="">全部門店</option>' +
    (brandId ? stores.filter(s => brandById[brandId].codes.includes(s.code)) : stores)
      .map(s => `<option value="${esc(s.code)}">${esc(s.name)}${s.active ? '' : '（停用）'}</option>`).join('')

  const today = new Date()
  const d90   = new Date(today); d90.setDate(today.getDate() - 90)
  const defaults = () => ({ brand: '', store: '', dateFrom: fmtDate(d90), dateTo: fmtDate(today), threshold: 4, includeSurvey: true })
  let filters = defaults()

  container.querySelector('.page-content').innerHTML = `
    <div class="filter-bar no-print">
      ${brands.length > 1 ? `
      <div class="filter-group">
        <label>品牌</label>
        <select class="form-control" id="a-brand">
          <option value="">全部品牌</option>
          ${brands.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}
        </select>
      </div>` : ''}
      ${stores.length > 1 ? `
      <div class="filter-group">
        <label>門店</label>
        <select class="form-control" id="a-store" style="min-width:200px">${storeOptionsHtml('')}</select>
      </div>` : ''}
      <div class="filter-group">
        <label>日期（起）</label>
        <input type="date" class="form-control" id="a-from" value="${filters.dateFrom}" />
      </div>
      <div class="filter-group">
        <label>日期（迄）</label>
        <input type="date" class="form-control" id="a-to" value="${filters.dateTo}" />
      </div>
      <div class="filter-group">
        <label>好評標準</label>
        <select class="form-control" id="a-threshold">
          ${[5, 4, 3, 2].map(n => `<option value="${n}" ${n === 4 ? 'selected' : ''}>${n} 星（分）以上</option>`).join('')}
        </select>
      </div>
      <label class="analysis-check" title="Ocard 問卷：5 項評分都達到好評標準才算好評">
        <input type="checkbox" id="a-survey" checked /> 納入 Ocard 問卷
      </label>
      <button class="btn btn-primary" id="btn-a-search">分析</button>
      <button class="btn btn-secondary" id="btn-a-reset">重置</button>
    </div>
    <div id="analysis-body">
      <div class="loading"><div class="spinner"></div> 分析中…</div>
    </div>
  `

  let state = null   // 最近一次的分析結果，供下載使用
  const exportBtns = ['btn-export-xlsx', 'btn-export-pdf'].map(id => document.getElementById(id))

  const readFilters = () => {
    filters.brand         = document.getElementById('a-brand')?.value ?? ''
    filters.store         = document.getElementById('a-store')?.value ?? ''
    filters.dateFrom      = document.getElementById('a-from').value
    filters.dateTo        = document.getElementById('a-to').value
    filters.threshold     = Number(document.getElementById('a-threshold').value)
    filters.includeSurvey = document.getElementById('a-survey').checked
  }

  const doLoad = async () => {
    exportBtns.forEach(b => (b.disabled = true))
    const body = document.getElementById('analysis-body')
    body.innerHTML = '<div class="loading"><div class="spinner"></div> 分析中…</div>'
    try {
      const current = await loadData(scope, brandById, ocardMap, filters, roleInfo)
      state = current
      renderResult(body, current)
      exportBtns.forEach(b => (b.disabled = false))
      if (current.items.length) runAi(current, () => state === current)
    } catch (e) {
      body.innerHTML = `<div class="empty-state"><div class="icon">⚠️</div><p>載入失敗：${esc(e.message ?? e)}</p></div>`
    }
  }

  document.getElementById('a-brand')?.addEventListener('change', e => {
    const sel = document.getElementById('a-store')
    if (!sel) return
    const prev = sel.value
    sel.innerHTML = storeOptionsHtml(e.target.value)
    sel.value = [...sel.options].some(o => o.value === prev) ? prev : ''
  })
  document.getElementById('btn-a-search').addEventListener('click', () => { readFilters(); doLoad() })
  document.getElementById('btn-a-reset').addEventListener('click', () => {
    filters = defaults()
    if (document.getElementById('a-brand')) document.getElementById('a-brand').value = ''
    if (document.getElementById('a-store')) document.getElementById('a-store').innerHTML = storeOptionsHtml('')
    document.getElementById('a-from').value = filters.dateFrom
    document.getElementById('a-to').value = filters.dateTo
    document.getElementById('a-threshold').value = '4'
    document.getElementById('a-survey').checked = true
    doLoad()
  })

  document.getElementById('btn-export-xlsx').addEventListener('click', () => state && exportExcel(state))
  document.getElementById('btn-export-pdf').addEventListener('click', () => state && exportPdf(state))
  document.getElementById('btn-ocard-import')?.addEventListener('click', () =>
    openImportModal(user, stores, ocardMap, async newMap => {
      ocardMap = newMap
      doLoad()
    }))

  doLoad()
}

// ══════════════════════════════════════
//  資料讀取與整理
// ══════════════════════════════════════
async function fetchAll(build) {
  const out = []
  for (let from = 0; ; from += FETCH_CHUNK) {
    const { data, error } = await build().range(from, from + FETCH_CHUNK - 1)
    if (error) throw error
    out.push(...data)
    if (data.length < FETCH_CHUNK) break
  }
  return out
}

async function loadData(scope, brandById, ocardMap, filters, roleInfo) {
  const { stores, nameByCode } = scope
  const codes = filters.store ? [filters.store]
    : filters.brand ? brandById[filters.brand].codes
    : hasGlobalAccess(roleInfo) ? null
    : stores.map(s => s.code)

  const from = filters.dateFrom ? `${filters.dateFrom} 00:00:00` : null
  const to   = filters.dateTo   ? `${filters.dateTo} 23:59:59`   : null

  const reviewsP = fetchAll(() => {
    let q = supabase.from('google_reviews')
      .select('id, location_id, branch_name, star_rating, review_content, review_time')
      .order('id')
    if (codes) q = q.in('location_id', codes)
    if (from)  q = q.gte('review_time', from)
    if (to)    q = q.lte('review_time', to)
    return q
  })

  // 問卷：依門店範圍找出對應的 Ocard 店名
  const codeSet = codes ? new Set(codes) : null
  const surveyStoreCode = {}
  for (const m of ocardMap) {
    if (codeSet && !codeSet.has(m.location_id)) continue
    surveyStoreCode[m.ocard_store] ??= m.location_id
  }
  const ocardStores = Object.keys(surveyStoreCode)

  const surveysP = filters.includeSurvey && ocardStores.length
    ? fetchAll(() => {
        let q = supabase.from('ocard_surveys')
          .select('id, ocard_store, completed_at, comment, new_item_comment, ' + SCORE_KEYS.join(', '))
          .in('ocard_store', ocardStores)
          .order('id')
        if (from) q = q.gte('completed_at', from)
        if (to)   q = q.lte('completed_at', to)
        return q
      })
    : Promise.resolve([])

  const [reviews, surveys] = await Promise.all([reviewsP, surveysP])
  const t = filters.threshold

  const items = []
  for (const r of reviews) {
    const stars = STAR_MAP[r.star_rating]
    if (!stars) continue
    const text = isMeaningfulText(r.review_content) ? r.review_content : ''
    items.push({
      source: 'google', date: r.review_time, code: r.location_id,
      storeName: nameByCode[r.location_id] ?? r.branch_name, stars, scores: null,
      text, extra: '', sentiment: stars >= t ? 'good' : 'bad',
    })
  }
  for (const s of surveys) {
    const sentiment = surveySentiment(s, t)
    if (!sentiment) continue
    const code = surveyStoreCode[s.ocard_store]
    items.push({
      source: 'survey', date: s.completed_at, code,
      storeName: nameByCode[code] ?? s.ocard_store, stars: null,
      scores: Object.fromEntries(SCORE_KEYS.map(k => [k, s[k]])),
      text: isMeaningfulText(s.comment) ? s.comment : '',
      extra: isMeaningfulText(s.new_item_comment) ? s.new_item_comment : '',
      sentiment,
    })
  }
  items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))

  // 送 AI 歸納的文字：意見＋新品想法；附上品牌讓 AI 判斷主餐
  const brandNameByCode = {}
  for (const b of scope.brands) for (const c of b.codes) brandNameByCode[c] ??= b.name
  for (const i of items) {
    i.aiText = normalizeText([i.text, i.extra].filter(Boolean).join(' ／ '))
    i.aiKey = i.aiText ? aiLabelKey(brandNameByCode[i.code] ?? '', i.aiText) : ''
    i.aiBrand = brandNameByCode[i.code] ?? ''
    i.ai = null
  }

  const scopeLabel = filters.store ? (nameByCode[filters.store] ?? filters.store)
    : filters.brand ? brandById[filters.brand].name : '全部門店'

  return {
    filters: { ...filters }, scopeLabel, items,
    surveyAvailable: ocardStores.length > 0,
    ai: { status: 'pending', done: 0, total: 0, failed: 0, error: '' },
  }
}

// ══════════════════════════════════════
//  畫面
// ══════════════════════════════════════
function summarize(items, threshold) {
  const g = items.filter(i => i.source === 'google')
  const s = items.filter(i => i.source === 'survey')
  const good = items.filter(i => i.sentiment === 'good').length
  const bad  = items.length - good

  const starDist = [1, 2, 3, 4, 5].map(n => g.filter(i => i.stars === n).length)
  const avgStars = g.length ? g.reduce((a, i) => a + i.stars, 0) / g.length : null

  const scoreStats = SCORE_KEYS.map(k => {
    const vals = s.map(i => i.scores[k]).filter(v => v != null)
    return {
      key: k, label: SCORE_LABELS[k], n: vals.length,
      avg: vals.length ? vals.reduce((a, v) => a + v, 0) / vals.length : null,
      lowPct: vals.length ? vals.filter(v => v < threshold).length / vals.length : null,
    }
  })

  const byMonth = {}
  for (const i of items) {
    const m = String(i.date).slice(0, 7)
    const e = byMonth[m] ??= { good: 0, bad: 0 }
    e[i.sentiment]++
  }

  const byStore = {}
  for (const i of items) {
    const e = byStore[i.storeName] ??= { google: 0, survey: 0, good: 0, bad: 0 }
    e[i.source]++
    e[i.sentiment]++
  }

  const bySource = {
    google: { good: g.filter(i => i.sentiment === 'good').length, total: g.length },
    survey: { good: s.filter(i => i.sentiment === 'good').length, total: s.length },
  }

  return { total: items.length, good, bad, g: g.length, s: s.length, starDist, avgStars, scoreStats, byMonth, byStore, bySource }
}

function renderResult(body, state) {
  const { filters, items, scopeLabel } = state
  const sum = summarize(items, filters.threshold)
  state.summary = sum
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0)
  const t = filters.threshold

  const filterDesc = [
    filters.store ? `門店：${scopeLabel}` : filters.brand ? `品牌：${scopeLabel}` : '全部門店',
    `${filters.dateFrom || '不限'} ～ ${filters.dateTo || '不限'}`,
    `好評標準：${t} 星（分）以上`,
    filters.includeSurvey ? (state.surveyAvailable ? '含 Ocard 問卷' : '此範圍沒有問卷資料') : '不含問卷',
  ].join('　')

  if (!items.length) {
    body.innerHTML = `
      <div class="dashboard-filter-desc">📅 ${esc(filterDesc)}</div>
      <div class="empty-state"><div class="icon">📭</div><p>此條件下沒有評論或問卷資料</p></div>`
    return
  }

  const months = Object.keys(sum.byMonth).sort()
  const maxMonth = Math.max(...months.map(m => sum.byMonth[m].good + sum.byMonth[m].bad), 1)
  const maxStar = Math.max(...sum.starDist, 1)
  const storeRows = Object.entries(sum.byStore).sort((a, b) => b[1].bad - a[1].bad || b[1].bad / (b[1].good + b[1].bad) - a[1].bad / (a[1].good + a[1].bad))

  body.innerHTML = `
    <div class="print-only print-title">
      <h1>評論分析報告</h1>
    </div>
    <div class="dashboard-filter-desc">📅 ${esc(filterDesc)}</div>

    <div class="stats-grid">
      <div class="stat-card success">
        <div class="label">👍 好評</div>
        <div class="value" style="color:var(--success)">${sum.good.toLocaleString()}</div>
        <div class="sub">占 ${pct(sum.good, sum.total)}%</div>
      </div>
      <div class="stat-card danger">
        <div class="label">👎 差評</div>
        <div class="value" style="color:var(--danger)">${sum.bad.toLocaleString()}</div>
        <div class="sub">占 ${pct(sum.bad, sum.total)}%</div>
      </div>
      <div class="stat-card">
        <div class="label">⭐ Google 評論</div>
        <div class="value">${sum.g.toLocaleString()}</div>
        <div class="sub">平均 ${sum.avgStars != null ? sum.avgStars.toFixed(2) : '—'} 星</div>
      </div>
      <div class="stat-card accent">
        <div class="label">📝 Ocard 問卷</div>
        <div class="value">${sum.s.toLocaleString()}</div>
        <div class="sub">${sum.s ? `5 項平均 ${avgOf(sum.scoreStats).toFixed(2)} 分` : (filters.includeSurvey ? '此範圍沒有問卷' : '未納入')}</div>
      </div>
    </div>

    <div class="analysis-grid">
      <div class="analysis-card">
        <div class="analysis-card-title">好評／差評比例</div>
        ${['google', 'survey'].filter(k => sum.bySource[k].total).map(k => {
          const s = sum.bySource[k], gp = pct(s.good, s.total)
          return `
          <div class="ratio-row">
            <div class="ratio-label">${k === 'google' ? 'Google 評論' : 'Ocard 問卷'}</div>
            <div class="ratio-bar">
              <div class="ratio-good" style="width:${gp}%">${gp >= 12 ? gp + '%' : ''}</div>
              <div class="ratio-bad" style="width:${100 - gp}%">${100 - gp >= 12 ? (100 - gp) + '%' : ''}</div>
            </div>
            <div class="ratio-num">${s.total.toLocaleString()}</div>
          </div>`
        }).join('')}
        <div class="chart-legend"><span class="lg lg-good"></span>好評 <span class="lg lg-bad"></span>差評</div>
      </div>

      <div class="analysis-card">
        <div class="analysis-card-title">每月趨勢</div>
        <div class="month-chart">
          ${months.map(m => {
            const e = sum.byMonth[m], tot = e.good + e.bad
            return `
            <div class="month-col" title="${m}：好評 ${e.good}、差評 ${e.bad}（差評 ${pct(e.bad, tot)}%）">
              <div class="month-badpct">${pct(e.bad, tot)}%</div>
              <div class="month-stack" style="height:${Math.max(4, (tot / maxMonth) * 140)}px">
                <div class="month-bad" style="flex:${e.bad}"></div>
                <div class="month-good" style="flex:${e.good}"></div>
              </div>
              <div class="month-label">${m.slice(2).replace('-', '/')}</div>
            </div>`
          }).join('')}
        </div>
        <div class="chart-legend"><span class="lg lg-good"></span>好評 <span class="lg lg-bad"></span>差評　柱上數字為差評比例</div>
      </div>

      ${sum.g ? `
      <div class="analysis-card">
        <div class="analysis-card-title">Google 星等分布</div>
        ${[5, 4, 3, 2, 1].map(n => `
          <div class="ratio-row">
            <div class="ratio-label">${'★'.repeat(n)}</div>
            <div class="ratio-bar plain">
              <div class="${n >= t ? 'ratio-good' : 'ratio-bad'}" style="width:${(sum.starDist[n - 1] / maxStar) * 100}%"></div>
            </div>
            <div class="ratio-num">${sum.starDist[n - 1].toLocaleString()}</div>
          </div>`).join('')}
      </div>` : ''}

      ${sum.s ? `
      <div class="analysis-card">
        <div class="analysis-card-title">問卷各項評分（低於 ${t} 分的比例）</div>
        ${sum.scoreStats.map(x => `
          <div class="ratio-row">
            <div class="ratio-label">${x.label}</div>
            <div class="ratio-bar plain">
              <div class="ratio-bad" style="width:${(x.lowPct ?? 0) * 100}%"></div>
            </div>
            <div class="ratio-num">${x.avg != null ? x.avg.toFixed(2) + ' 分' : '—'}<span class="text-muted">・${x.lowPct != null ? Math.round(x.lowPct * 100) : 0}%</span></div>
          </div>`).join('')}
      </div>` : ''}
    </div>

    <div class="analysis-grid three" id="ai-clouds">${cloudsHtml(state)}</div>

    ${storeRows.length > 1 ? `
    <div class="table-wrap analysis-section">
      <div class="table-info"><span>各門店好評／差評</span><span>依差評數排序</span></div>
      <table>
        <thead><tr><th>門店</th><th>Google 評論</th><th>Ocard 問卷</th><th>好評</th><th>差評</th><th>差評比例</th></tr></thead>
        <tbody>${storeRows.map(([name, e]) => `
          <tr><td>${esc(name)}</td><td>${e.google}</td><td>${e.survey}</td>
          <td class="text-success">${e.good}</td><td class="text-danger">${e.bad}</td>
          <td><strong>${pct(e.bad, e.good + e.bad)}%</strong></td></tr>`).join('')}
        </tbody>
      </table>
    </div>` : ''}

    <div class="table-wrap analysis-section no-print" id="content-list"></div>
    <div class="print-only print-note">完整內容明細請下載 Excel。</div>
  `

  setupList(state)
}

function avgOf(scoreStats) {
  const v = scoreStats.filter(x => x.avg != null)
  return v.length ? v.reduce((a, x) => a + x.avg * x.n, 0) / v.reduce((a, x) => a + x.n, 0) : 0
}

// ══════════════════════════════════════
//  AI 關鍵字
// ══════════════════════════════════════
const CLOUDS = [
  { id: 'good-pros', sent: 'good', kind: 'pros', icon: '👍', title: '好評亮點',           hint: '好評中顧客肯定的點' },
  { id: 'bad-cons',  sent: 'bad',  kind: 'cons', icon: '👎', title: '差評問題',           hint: '差評中顧客不滿的點' },
  { id: 'good-cons', sent: 'good', kind: 'cons', icon: '💡', title: '好評顧客的改善建議', hint: '給好評、但仍提出的建議' },
]
const CLOUD_MAX = 40

function cloudLists(state) {
  const out = {}
  for (const c of CLOUDS) out[c.id] = countLabels(state.items.filter(i => i.sentiment === c.sent), c.kind)
  return out
}

function cloudsHtml(state) {
  const ai = state.ai
  if (ai.status === 'error') {
    return `<div class="analysis-card ai-span"><div class="analysis-card-title">🤖 AI 關鍵字</div>
      <div class="empty-state"><div class="icon">⚠️</div><p>${esc(ai.error)}</p></div></div>`
  }
  if (ai.status !== 'done') {
    const pct = ai.total ? Math.round((ai.done / ai.total) * 100) : 0
    return `<div class="analysis-card ai-span"><div class="analysis-card-title">🤖 AI 關鍵字</div>
      <div class="ai-progress">
        <div class="spinner"></div>
        <div>AI 正在閱讀並歸納 ${ai.total ? `${ai.total.toLocaleString()} 則內容（${ai.done.toLocaleString()} 則完成）` : '內容'}…<br>
          <span class="text-muted fs-sm">第一次分析較久；已歸納過的內容會存起來，下次直接讀取。</span></div>
      </div>
      <div class="ai-progress-bar"><div style="width:${pct}%"></div></div></div>`
  }
  const lists = cloudLists(state)
  return CLOUDS.map(c => {
    const list = lists[c.id].slice(0, CLOUD_MAX)
    return `
    <div class="analysis-card">
      <div class="analysis-card-title">${c.icon} ${c.title} <span class="ai-hint">${c.hint}・數字為則數</span></div>
      ${list.length ? `<div class="ai-cloud ai-${c.sent}-${c.kind}">${cloudWords(list, c)}</div>`
        : '<div class="empty-state"><p>沒有相關內容</p></div>'}
    </div>`
  }).join('') + (ai.failed ? `<div class="ai-span text-muted fs-sm">有 ${ai.failed.toLocaleString()} 則 AI 未能歸納，重新按「分析」會再試一次。</div>` : '')
}

// 大的放中間，往兩側遞減
function cloudWords(list, c) {
  const max = Math.sqrt(list[0].count), min = Math.sqrt(list[list.length - 1].count)
  const ordered = []
  list.forEach((k, idx) => (idx % 2 ? ordered.push(k) : ordered.unshift(k)))
  return ordered.map(k => {
    const r = max > min ? (Math.sqrt(k.count) - min) / (max - min) : 1
    return `<button class="ai-word${r > 0.35 ? ' strong' : ''}" style="font-size:${Math.round(13 + r * 23)}px;opacity:${(0.6 + 0.4 * r).toFixed(2)}"
      data-sent="${c.sent}" data-kind="${c.kind}" data-word="${esc(k.word)}" title="${esc(k.word)}：${k.count} 則">${esc(k.word)}<sup>${k.count}</sup></button>`
  }).join('')
}

async function runAi(state, isCurrent) {
  const withText = state.items.filter(i => i.aiKey)
  state.ai.total = new Set(withText.map(i => i.aiKey)).size
  const refresh = () => {
    if (!isCurrent()) return
    const el = document.getElementById('ai-clouds')
    if (el) el.innerHTML = cloudsHtml(state)
  }
  refresh()
  try {
    const { labels, failed } = await labelTexts(withText.map(i => ({ brand: i.aiBrand, text: i.aiText })), (done, total) => {
      state.ai.done = done
      state.ai.total = total
      refresh()
    })
    for (const i of withText) i.ai = labels.get(i.aiKey) ?? null
    state.ai.failed = failed
    state.ai.status = 'done'
  } catch (e) {
    state.ai.status = 'error'
    state.ai.error = e instanceof AiLabelError ? e.message : `AI 歸納失敗：${e.message ?? e}`
  }
  refresh()
  if (isCurrent()) state.refreshList?.()
}

function setupList(state) {
  const wrap = document.getElementById('content-list')
  const view = { sent: 'bad', label: null, textOnly: true, page: 1 }   // label: { kind, word }

  const render = () => {
    let rows = state.items.filter(i => i.sentiment === view.sent)
    if (view.textOnly) rows = rows.filter(i => i.text || i.extra)
    if (view.label) rows = rows.filter(i => i.ai?.[view.label.kind]?.includes(view.label.word))
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
    view.page = Math.min(view.page, pages)
    const pageRows = rows.slice((view.page - 1) * PAGE_SIZE, view.page * PAGE_SIZE)
    const goodN = state.summary.good, badN = state.summary.bad

    wrap.innerHTML = `
      <div class="list-toolbar">
        <div class="tabs mb-0">
          <button class="tab-btn ${view.sent === 'bad' ? 'active' : ''}" data-sent="bad">👎 差評（${badN.toLocaleString()}）</button>
          <button class="tab-btn ${view.sent === 'good' ? 'active' : ''}" data-sent="good">👍 好評（${goodN.toLocaleString()}）</button>
        </div>
        <div class="d-flex gap-2 align-center">
          ${view.label ? `<span class="chip">${view.label.kind === 'pros' ? '👍' : '👎'} ${esc(view.label.word)} <button class="chip-remove" id="kw-clear">✕</button></span>` : ''}
          <label class="analysis-check"><input type="checkbox" id="text-only" ${view.textOnly ? 'checked' : ''}/> 只顯示有文字的內容</label>
          <span class="text-muted fs-sm">${rows.length.toLocaleString()} 筆</span>
        </div>
      </div>
      ${rows.length ? `
      <table class="analysis-table">
        <thead><tr><th style="width:90px">來源</th><th style="width:110px">日期</th><th style="width:200px">門店</th><th style="width:150px">評分</th><th>內容</th></tr></thead>
        <tbody>${pageRows.map(i => `
          <tr>
            <td><span class="badge ${i.source === 'google' ? 'badge-primary' : 'badge-processing'}">${i.source === 'google' ? 'Google' : '問卷'}</span></td>
            <td class="fs-sm">${esc(String(i.date).slice(0, 10))}</td>
            <td class="fs-sm">${esc(i.storeName)}</td>
            <td>${i.stars ? `<span class="stars-sm">${'★'.repeat(i.stars)}${'☆'.repeat(5 - i.stars)}</span>` : scoreHtml(i.scores, state.filters.threshold)}</td>
            <td class="analysis-text">${i.text ? esc(i.text) : '<span class="text-muted">（無文字）</span>'}
              ${i.extra ? `<div class="analysis-extra">新品想法：${esc(i.extra)}</div>` : ''}
              ${i.ai && (i.ai.pros.length || i.ai.cons.length) ? `<div class="ai-tags">${
                i.ai.pros.map(w => `<span class="ai-tag pros">${esc(w)}</span>`).join('') +
                i.ai.cons.map(w => `<span class="ai-tag cons">${esc(w)}</span>`).join('')}</div>` : ''}</td>
          </tr>`).join('')}
        </tbody>
      </table>
      ${pages > 1 ? `
      <div class="pagination">
        <button class="page-btn" data-pg="${view.page - 1}" ${view.page <= 1 ? 'disabled' : ''}>‹</button>
        <span class="fs-sm text-muted">第 ${view.page} / ${pages} 頁</span>
        <button class="page-btn" data-pg="${view.page + 1}" ${view.page >= pages ? 'disabled' : ''}>›</button>
      </div>` : ''}` : '<div class="empty-state"><div class="icon">📭</div><p>沒有符合的內容</p></div>'}
    `
    wrap.querySelectorAll('.tab-btn[data-sent]').forEach(b => b.addEventListener('click', () => { view.sent = b.dataset.sent; view.page = 1; render() }))
    wrap.querySelector('#text-only')?.addEventListener('change', e => { view.textOnly = e.target.checked; view.page = 1; render() })
    wrap.querySelector('#kw-clear')?.addEventListener('click', () => { view.label = null; view.page = 1; render() })
    wrap.querySelectorAll('.page-btn[data-pg]').forEach(b => b.addEventListener('click', () => { view.page = Number(b.dataset.pg); render() }))
  }

  // 文字雲會在 AI 完成後重畫，用事件委派
  document.getElementById('ai-clouds')?.addEventListener('click', e => {
    const btn = e.target.closest('.ai-word')
    if (!btn) return
    view.sent = btn.dataset.sent
    view.label = { kind: btn.dataset.kind, word: btn.dataset.word }
    view.page = 1
    render()
    wrap.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })

  state.refreshList = render
  render()
}

function scoreHtml(scores, t) {
  return `<div class="score-mini">${SCORE_KEYS.map(k => scores[k] == null ? ''
    : `<span class="${scores[k] < t ? 'low' : ''}" title="${SCORE_LABELS[k]}">${SCORE_LABELS[k].slice(0, 2)} ${scores[k]}</span>`).join('')}</div>`
}

// ══════════════════════════════════════
//  下載
// ══════════════════════════════════════
function fileBase(state) {
  const f = state.filters
  return `評論分析_${state.scopeLabel}_${f.dateFrom || '起'}_${f.dateTo || '迄'}`.replace(/[\\/:*?"<>|]/g, '_')
}

async function exportExcel(state) {
  const XLSX = await import('xlsx')
  const { filters: f, summary: s, items } = state
  const wb = XLSX.utils.book_new()
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0)

  const summary = [
    ['評論分析報告'],
    ['範圍', state.scopeLabel],
    ['期間', `${f.dateFrom || '不限'} ～ ${f.dateTo || '不限'}`],
    ['好評標準', `${f.threshold} 星（分）以上；問卷需 5 項評分都達標才算好評`],
    ['納入 Ocard 問卷', f.includeSurvey ? '是' : '否'],
    [],
    ['項目', '筆數', '比例 (%)'],
    ['總計', s.total, 100],
    ['好評', s.good, pct(s.good, s.total)],
    ['差評', s.bad, pct(s.bad, s.total)],
    ['Google 評論', s.g, pct(s.g, s.total)],
    ['Ocard 問卷', s.s, pct(s.s, s.total)],
    [],
    ['Google 平均星等', s.avgStars != null ? Math.round(s.avgStars * 100) / 100 : ''],
    ...[5, 4, 3, 2, 1].map(n => [`${n} 星`, s.starDist[n - 1]]),
  ]
  if (s.s) {
    summary.push([], ['問卷項目', '平均分', `低於 ${f.threshold} 分比例 (%)`, '填答數'])
    for (const x of s.scoreStats) summary.push([x.label, x.avg != null ? Math.round(x.avg * 100) / 100 : '', x.lowPct != null ? Math.round(x.lowPct * 1000) / 10 : '', x.n])
  }
  summary.push([], ['月份', '好評', '差評', '差評比例 (%)'])
  for (const m of Object.keys(s.byMonth).sort()) {
    const e = s.byMonth[m]
    summary.push([m, e.good, e.bad, pct(e.bad, e.good + e.bad)])
  }
  const ws1 = XLSX.utils.aoa_to_sheet(summary)
  ws1['!cols'] = [{ wch: 18 }, { wch: 40 }, { wch: 18 }, { wch: 10 }]
  XLSX.utils.book_append_sheet(wb, ws1, '摘要')

  const stores = [['門店', 'Google 評論', 'Ocard 問卷', '好評', '差評', '差評比例 (%)']]
  for (const [name, e] of Object.entries(s.byStore)) stores.push([name, e.google, e.survey, e.good, e.bad, pct(e.bad, e.good + e.bad)])
  const ws2 = XLSX.utils.aoa_to_sheet(stores)
  ws2['!cols'] = [{ wch: 40 }, { wch: 12 }, { wch: 12 }, { wch: 8 }, { wch: 8 }, { wch: 12 }]
  XLSX.utils.book_append_sheet(wb, ws2, '各門店')

  const lists = state.ai.status === 'done' ? cloudLists(state) : null
  const kwRows = [['排名', ...CLOUDS.flatMap((c, idx) => [...(idx ? [''] : []), c.title, '則數'])]]
  if (lists) {
    const n = Math.max(...CLOUDS.map(c => lists[c.id].length))
    for (let i = 0; i < n; i++) {
      kwRows.push([i + 1, ...CLOUDS.flatMap((c, idx) => {
        const k = lists[c.id][i]
        return [...(idx ? [''] : []), k?.word ?? '', k?.count ?? '']
      })])
    }
  } else {
    kwRows.push(['', state.ai.status === 'error' ? state.ai.error : 'AI 歸納尚未完成，請等文字雲出現後再下載'])
  }
  const ws3 = XLSX.utils.aoa_to_sheet(kwRows)
  ws3['!cols'] = [{ wch: 6 }, { wch: 18 }, { wch: 8 }, { wch: 3 }, { wch: 18 }, { wch: 8 }, { wch: 3 }, { wch: 20 }, { wch: 8 }]
  XLSX.utils.book_append_sheet(wb, ws3, '關鍵字')

  const detail = items.map(i => ({
    來源: i.source === 'google' ? 'Google 評論' : 'Ocard 問卷',
    分類: i.sentiment === 'good' ? '好評' : '差評',
    日期: String(i.date).slice(0, 16),
    門店: i.storeName,
    星等: i.stars ?? '',
    ...Object.fromEntries(SCORE_KEYS.map(k => [SCORE_LABELS[k], i.scores?.[k] ?? ''])),
    內容: i.text,
    新品想法: i.extra,
    AI肯定: i.ai?.pros.join('、') ?? '',
    AI問題: i.ai?.cons.join('、') ?? '',
  }))
  const ws4 = XLSX.utils.json_to_sheet(detail)
  ws4['!cols'] = [{ wch: 11 }, { wch: 6 }, { wch: 17 }, { wch: 36 }, { wch: 5 }, { wch: 5 }, { wch: 5 }, { wch: 5 }, { wch: 8 }, { wch: 5 }, { wch: 80 }, { wch: 40 }, { wch: 30 }, { wch: 30 }]
  ws4['!autofilter'] = { ref: ws4['!ref'] }
  XLSX.utils.book_append_sheet(wb, ws4, '明細')

  XLSX.writeFile(wb, fileBase(state) + '.xlsx')
}

function exportPdf(state) {
  const prev = document.title
  document.title = fileBase(state)
  const restore = () => { document.title = prev; window.removeEventListener('afterprint', restore) }
  window.addEventListener('afterprint', restore)
  toast('請在列印視窗選擇「另存為 PDF」', 'info', 4000)
  setTimeout(() => window.print(), 300)
}

// ══════════════════════════════════════
//  Ocard 匯入
// ══════════════════════════════════════
function openImportModal(user, stores, ocardMap, onDone) {
  const backdrop = document.createElement('div')
  backdrop.className = 'modal-backdrop'
  backdrop.innerHTML = `
    <div class="modal" style="max-width:720px">
      <div class="modal-header">
        <h3>📥 匯入 Ocard 問卷</h3>
        <button class="btn-close" id="imp-close">✕</button>
      </div>
      <div class="modal-body">
        <p class="fs-sm text-muted mb-2">
          請選擇 Ocard 匯出的「問券調查明細」Excel 檔。檔案在瀏覽器內讀取，
          <strong>手機、名稱、生日、會員卡號、會員等級、性別、最佳服務人員不會讀取也不會儲存</strong>；
          意見中出現的電話與 email 會自動遮蔽。重複匯入同一期間不會產生重複資料。
        </p>
        <input type="file" id="imp-file" accept=".xls,.xlsx" class="form-control" />
        <div id="imp-preview" class="mt-2"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="imp-cancel">取消</button>
        <button class="btn btn-primary" id="imp-go" disabled>開始匯入</button>
      </div>
    </div>`
  document.body.appendChild(backdrop)

  let parsed = null
  let busy = false
  const close = () => { if (!busy) backdrop.remove() }
  backdrop.querySelector('#imp-close').addEventListener('click', close)
  backdrop.querySelector('#imp-cancel').addEventListener('click', close)
  const preview = backdrop.querySelector('#imp-preview')
  const goBtn = backdrop.querySelector('#imp-go')

  const mappedCodes = name => ocardMap.filter(m => m.ocard_store === name).map(m => m.location_id)
  const nameOf = code => stores.find(s => s.code === code)?.name ?? code
  const guess = name => {
    const branch = name.replace(/^.*?\s/, '').trim()
    return stores.find(s => branch && s.name.includes(branch))?.code ?? ''
  }

  backdrop.querySelector('#imp-file').addEventListener('change', async e => {
    const file = e.target.files[0]
    parsed = null
    goBtn.disabled = true
    if (!file) { preview.innerHTML = ''; return }
    preview.innerHTML = '<div class="loading"><div class="spinner"></div> 讀取中…</div>'
    try {
      parsed = await parseOcardFile(file)
    } catch (err) {
      preview.innerHTML = `<div class="text-danger">讀取失敗：${esc(err.message ?? err)}</div>`
      return
    }
    const st = parsed.stats
    preview.innerHTML = `
      <div class="info-block fs-sm">
        共 ${st.total.toLocaleString()} 筆，已完成填寫 <strong>${st.valid.toLocaleString()}</strong> 筆
        （未完成 ${st.incomplete.toLocaleString()} 筆不匯入）；完成時間 ${st.dateFrom} ～ ${st.dateTo}
      </div>
      <table class="mt-2">
        <thead><tr><th>Ocard 店別</th><th>筆數</th><th>對應門店</th></tr></thead>
        <tbody>${Object.entries(st.byStore).map(([name, n]) => {
          const codes = mappedCodes(name)
          return `<tr>
            <td class="fs-sm">${esc(name)}</td><td>${n.toLocaleString()}</td>
            <td>${codes.length ? `<span class="fs-sm">${codes.map(c => esc(nameOf(c))).join('<br>')}</span>`
              : `<select class="form-control imp-map" data-name="${esc(name)}">
                   <option value="">（請選擇門店）</option>
                   ${stores.map(s => `<option value="${esc(s.code)}" ${s.code === guess(name) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
                 </select>`}</td>
          </tr>`
        }).join('')}</tbody>
      </table>
      <p class="fs-xs text-muted mt-1">未對應門店的店別不會匯入。</p>`
    goBtn.disabled = false
  })

  goBtn.addEventListener('click', async () => {
    if (!parsed) return
    busy = true
    goBtn.disabled = true
    try {
      // 1. 新的店別對應
      const newMaps = [...preview.querySelectorAll('.imp-map')]
        .filter(sel => sel.value).map(sel => ({ ocard_store: sel.dataset.name, location_id: sel.value }))
      if (newMaps.length) {
        const { error } = await supabase.from('ocard_store_map').upsert(newMaps, { onConflict: 'ocard_store,location_id', ignoreDuplicates: true })
        if (error) throw error
      }
      const mappedNames = new Set([...ocardMap.map(m => m.ocard_store), ...newMaps.map(m => m.ocard_store)])
      const rows = parsed.records.filter(r => mappedNames.has(r.ocard_store)).map(r => ({ ...r, imported_by: user?.email ?? null }))

      // 2. 分批寫入，已存在的略過
      let inserted = 0
      for (let i = 0; i < rows.length; i += 500) {
        goBtn.textContent = `匯入中 ${Math.min(i + 500, rows.length).toLocaleString()} / ${rows.length.toLocaleString()}`
        const { data, error } = await supabase.from('ocard_surveys')
          .upsert(rows.slice(i, i + 500), { onConflict: 'survey_hash', ignoreDuplicates: true })
          .select('id')
        if (error) throw error
        inserted += data?.length ?? 0
      }
      const skippedStores = parsed.records.length - rows.length
      toast(`匯入完成：新增 ${inserted.toLocaleString()} 筆，已存在 ${(rows.length - inserted).toLocaleString()} 筆` +
        (skippedStores ? `，未對應門店 ${skippedStores.toLocaleString()} 筆未匯入` : ''), 'success', 6000)

      const { data: mapData } = await supabase.from('ocard_store_map').select('ocard_store, location_id')
      parsed = null
      busy = false
      backdrop.remove()
      onDone(mapData ?? ocardMap)
    } catch (err) {
      busy = false
      goBtn.disabled = false
      goBtn.textContent = '開始匯入'
      toast('匯入失敗：' + (err.message ?? err), 'error', 6000)
    }
  })
}

function fmtDate(d) {
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
