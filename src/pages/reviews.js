import { apiPost } from '../lib/api.js'
import { supabase } from '../lib/supabase.js'
import { getAccessibleStores, hasGlobalAccess } from '../lib/auth.js'
import { toast } from '../lib/toast.js'

const PAGE_SIZE = 20

const STATUS_BADGE = {
  '未處理': 'badge-unprocessed',
  '待回覆': 'badge-pending',
  '處理中': 'badge-processing',
  '已回覆': 'badge-replied',
  '已完成': 'badge-done',
}
// 待回覆、已完成由 n8n 寫入（負評待回覆／好評不需回覆）；已回覆 = 已送出至 Google
const STATUSES = Object.keys(STATUS_BADGE)

const STAR_MAP = { 'ONE': 1, 'TWO': 2, 'THREE': 3, 'FOUR': 4, 'FIVE': 5 }

// 可排序欄位：label → { col: DB欄位, numeric: 是否數字排序 }
const SORT_COLS = {
  branch_name:    { label: '門店' },
  reviewer_name:  { label: '評論者' },
  star_rating:    { label: '星級', clientSort: true },   // text→需 client 轉換
  review_time:    { label: '評論時間' },
  process_status: { label: '狀態' },
}

function starsHtml(rating) {
  const n = STAR_MAP[rating] ?? parseInt(rating) ?? 0
  return '<span class="stars">' + '★'.repeat(n) + '☆'.repeat(5 - n) + '</span>'
}

function fmtDate(ts) {
  if (!ts) return '—'
  return new Date(ts).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })
}

export async function renderReviews(container, user, roleInfo, opts = {}) {
  const { stores, brands, nameByCode } = await getAccessibleStores(roleInfo)
  const brandById  = Object.fromEntries(brands.map(b => [b.id, b]))
  const storeLabel = r => nameByCode[r.location_id] ?? r.branch_name ?? '—'

  let currentPage = 1
  let filters = {
    brand:    '',
    store:    opts.filterStore    || '',
    dateFrom: opts.filterDateFrom || '',
    dateTo:   opts.filterDateTo   || '',
    star:     '',
    status:   '',
    search:   '',
  }
  let sort = { col: 'review_time', dir: 'desc' }

  const storeOptionsHtml = (brandId, selected) => {
    const list = brandId ? stores.filter(s => brandById[brandId].codes.includes(s.code)) : stores
    return `<option value="">全部門店</option>` +
      list.map(s => `<option value="${esc(s.code)}" ${selected === s.code ? 'selected' : ''}>${esc(s.name)}${s.active ? '' : '（停用）'}</option>`).join('')
  }

  // 麵包屑：從總覽點進來時顯示（含日期資訊）
  const hasDashboardFilter = opts.filterStore || opts.filterDateFrom || opts.filterDateTo
  const breadcrumbSub = [
    opts.filterStore    ? (nameByCode[opts.filterStore] ?? opts.filterStoreName ?? opts.filterStore) : null,
    opts.filterDateFrom ? opts.filterDateFrom : null,
    opts.filterDateTo   ? `～ ${opts.filterDateTo}` : null,
  ].filter(Boolean).join('　')

  const breadcrumb = hasDashboardFilter ? `
    <div class="breadcrumb">
      <span class="breadcrumb-link" id="bc-dashboard">📊 數據總覽</span>
      <span class="breadcrumb-sep">›</span>
      <span class="breadcrumb-current">${esc(breadcrumbSub)}</span>
    </div>
  ` : ''

  container.innerHTML = `
    <div class="page-header">
      <h2>📋 評論列表</h2>
    </div>
    <div class="page-content">
      ${breadcrumb}
      <div class="filter-bar">
        ${brands.length > 1 ? `
        <div class="filter-group">
          <label>品牌</label>
          <select class="form-control" id="f-brand">
            <option value="">全部品牌</option>
            ${brands.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}
          </select>
        </div>` : ''}
        ${stores.length > 1 ? `
        <div class="filter-group">
          <label>門店</label>
          <select class="form-control" id="f-store">
            ${storeOptionsHtml('', filters.store)}
          </select>
        </div>` : ''}
        <div class="filter-group">
          <label>日期（起）</label>
          <input type="date" class="form-control" id="f-date-from" value="${filters.dateFrom}" />
        </div>
        <div class="filter-group">
          <label>日期（迄）</label>
          <input type="date" class="form-control" id="f-date-to" value="${filters.dateTo}" />
        </div>
        <div class="filter-group">
          <label>星級</label>
          <select class="form-control" id="f-star">
            <option value="">全部</option>
            <option value="ONE">⭐ 1星</option>
            <option value="TWO">⭐⭐ 2星</option>
            <option value="THREE">⭐⭐⭐ 3星</option>
            <option value="FOUR">⭐⭐⭐⭐ 4星</option>
            <option value="FIVE">⭐⭐⭐⭐⭐ 5星</option>
          </select>
        </div>
        <div class="filter-group">
          <label>狀態</label>
          <select class="form-control" id="f-status">
            <option value="">全部</option>
            ${STATUSES.map(s => `<option value="${s}">${s}</option>`).join('')}
          </select>
        </div>
        <div class="filter-group">
          <label>搜尋評論</label>
          <input class="form-control" id="f-search" placeholder="關鍵字…" style="min-width:160px" />
        </div>
        <button class="btn btn-primary" id="btn-search">搜尋</button>
        <button class="btn btn-secondary" id="btn-reset">重置</button>
      </div>

      <div id="reviews-table-wrap"></div>
    </div>
  `

  document.getElementById('bc-dashboard')?.addEventListener('click', async () => {
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'))
    document.querySelector('.nav-item[data-page="dashboard"]')?.classList.add('active')
    const { navigateTo } = await import('./layout.js')
    navigateTo('dashboard', user, roleInfo)
  })

  // 切換品牌時，門店選單只列出該品牌的門店
  document.getElementById('f-brand')?.addEventListener('change', e => {
    const storeSel = document.getElementById('f-store')
    if (storeSel) storeSel.innerHTML = storeOptionsHtml(e.target.value, storeSel.value)
  })

  const readFilters = () => ({
    brand:    document.getElementById('f-brand')?.value     ?? '',
    store:    document.getElementById('f-store')?.value     ?? '',
    dateFrom: document.getElementById('f-date-from')?.value ?? '',
    dateTo:   document.getElementById('f-date-to')?.value   ?? '',
    star:     document.getElementById('f-star').value,
    status:   document.getElementById('f-status').value,
    search:   document.getElementById('f-search').value.trim(),
  })

  const doSearch = () => {
    filters = readFilters()
    currentPage = 1
    loadReviews()
  }

  document.getElementById('btn-search').addEventListener('click', doSearch)
  document.getElementById('btn-reset').addEventListener('click', () => {
    if (document.getElementById('f-brand'))     document.getElementById('f-brand').value     = ''
    if (document.getElementById('f-store'))     document.getElementById('f-store').innerHTML = storeOptionsHtml('', '')
    if (document.getElementById('f-date-from')) document.getElementById('f-date-from').value = ''
    if (document.getElementById('f-date-to'))   document.getElementById('f-date-to').value   = ''
    document.getElementById('f-star').value   = ''
    document.getElementById('f-status').value = ''
    document.getElementById('f-search').value = ''
    filters = { brand: '', store: '', dateFrom: '', dateTo: '', star: '', status: '', search: '' }
    currentPage = 1
    loadReviews()
  })
  document.getElementById('f-search').addEventListener('keydown', e => {
    if (e.key === 'Enter') doSearch()
  })

  // ── 排序切換 ──────────────────────────────────────────────
  function setSort(col) {
    if (sort.col === col) {
      sort.dir = sort.dir === 'asc' ? 'desc' : 'asc'
    } else {
      sort.col = col
      sort.dir = col === 'review_time' ? 'desc' : 'asc'
    }
    currentPage = 1
    loadReviews()
  }

  function sortIcon(col) {
    if (sort.col !== col) return '<span class="sort-icon sort-idle">⇅</span>'
    return sort.dir === 'asc'
      ? '<span class="sort-icon sort-asc">↑</span>'
      : '<span class="sort-icon sort-desc">↓</span>'
  }

  function thSortable(col, label, extraStyle = '') {
    const active = sort.col === col ? 'th-sorted' : ''
    return `<th class="th-sortable ${active}" data-sort="${col}" style="${extraStyle}">${label} ${sortIcon(col)}</th>`
  }

  // ── 資料載入 ──────────────────────────────────────────────
  async function loadReviews() {
    const wrap = document.getElementById('reviews-table-wrap')
    wrap.innerHTML = '<div class="loading"><div class="spinner"></div> 載入評論…</div>'

    try {
      const isClientSort = SORT_COLS[sort.col]?.clientSort

      let query = supabase
        .from('google_reviews')
        .select('*', { count: 'exact' })

      if (filters.brand)                   query = query.in('location_id', brandById[filters.brand].codes)
      else if (!hasGlobalAccess(roleInfo)) query = query.in('location_id', stores.map(s => s.code))

      if (!isClientSort) {
        query = query.order(sort.col, { ascending: sort.dir === 'asc' })
      } else {
        query = query.order('review_time', { ascending: false })
      }

      if (filters.store)    query = query.eq('location_id', filters.store)
      if (filters.dateFrom) query = query.gte('review_time', new Date(filters.dateFrom + 'T00:00:00').toISOString())
      if (filters.dateTo)   query = query.lte('review_time', new Date(filters.dateTo   + 'T23:59:59').toISOString())
      if (filters.star)     query = query.eq('star_rating', filters.star)
      if (filters.status)   query = query.eq('process_status', filters.status)
      if (filters.search)   query = query.ilike('review_content', `%${filters.search}%`)

      const from = (currentPage - 1) * PAGE_SIZE
      query = query.range(from, from + PAGE_SIZE - 1)

      let { data, count, error } = await query
      if (error) throw error

      // 星級 client-side 排序（同頁內）
      if (isClientSort && data) {
        data = [...data].sort((a, b) => {
          const va = STAR_MAP[a.star_rating] ?? 0
          const vb = STAR_MAP[b.star_rating] ?? 0
          return sort.dir === 'asc' ? va - vb : vb - va
        })
      }

      renderTable(wrap, data ?? [], count ?? 0)
    } catch (err) {
      wrap.innerHTML = `<div class="empty-state"><div class="icon">⚠️</div><p>載入失敗：${err.message}</p></div>`
    }
  }

  // ── 渲染表格 ──────────────────────────────────────────────
  function renderTable(wrap, rows, total) {
    const totalPages = Math.ceil(total / PAGE_SIZE)

    wrap.innerHTML = `
      <div class="table-wrap">
        <div class="table-info">
          <span>共 <strong>${total}</strong> 筆評論</span>
          <span>第 ${currentPage} / ${totalPages || 1} 頁</span>
        </div>
        ${rows.length === 0 ? `
          <div class="empty-state"><div class="icon">💬</div><p>目前沒有符合條件的評論</p></div>
        ` : `
        <table>
          <thead>
            <tr>
              ${thSortable('branch_name',    '門店',     'min-width:130px')}
              ${thSortable('reviewer_name',  '評論者',   'min-width:90px')}
              ${thSortable('star_rating',    '星級',     'min-width:100px')}
              <th>評論內容</th>
              ${thSortable('review_time',    '評論時間', 'white-space:nowrap')}
              ${thSortable('process_status', '狀態',     'min-width:80px')}
              <th style="min-width:56px">操作</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(r => `
              <tr>
                <td class="text-truncate" style="max-width:160px">${esc(storeLabel(r))}</td>
                <td>${esc(r.reviewer_name ?? '匿名')}</td>
                <td>${starsHtml(r.star_rating)}</td>
                <td class="text-truncate">${esc(r.review_content ?? '（無內容）')}</td>
                <td style="white-space:nowrap">${fmtDate(r.review_time)}</td>
                <td>
                  <span class="badge ${STATUS_BADGE[r.process_status] ?? ''}">${esc(r.process_status ?? '未處理')}</span>
                </td>
                <td>
                  <button class="btn btn-secondary btn-sm btn-detail" data-id="${r.id}">查看</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
        <div class="pagination">
          <button class="page-btn" id="pg-prev" ${currentPage <= 1 ? 'disabled' : ''}>‹</button>
          ${Array.from({ length: totalPages }, (_, i) => i + 1)
            .filter(p => Math.abs(p - currentPage) <= 2)
            .map(p => `<button class="page-btn ${p === currentPage ? 'active' : ''}" data-pg="${p}">${p}</button>`)
            .join('')}
          <button class="page-btn" id="pg-next" ${currentPage >= totalPages ? 'disabled' : ''}>›</button>
        </div>
        `}
      </div>
    `

    // 排序點擊
    wrap.querySelectorAll('.th-sortable').forEach(th => {
      th.addEventListener('click', () => setSort(th.dataset.sort))
    })

    wrap.querySelectorAll('.btn-detail').forEach(btn => {
      btn.addEventListener('click', () => openModal(rows.find(r => r.id == btn.dataset.id)))
    })

    wrap.querySelectorAll('[data-pg]').forEach(btn => {
      btn.addEventListener('click', () => { currentPage = +btn.dataset.pg; loadReviews() })
    })

    document.getElementById('pg-prev')?.addEventListener('click', () => { currentPage--; loadReviews() })
    document.getElementById('pg-next')?.addEventListener('click', () => { currentPage++; loadReviews() })
  }

  // ── 詳情 Modal ────────────────────────────────────────────
  function openModal(review) {
    const isClosed   = review.is_closed
    const hasReplied = review.process_status === '已回覆' && review.reply_content
    const userEmail  = user?.email ?? ''
    const canReply   = roleInfo.canReply === true
    const canDraft   = canReply && !isClosed && !hasReplied
    // 「已完成」的好評，ai_reply 存的是 n8n 的判斷原因而不是回覆草稿；有署名的才是草稿
    const hasDraft   = !!review.ai_reply && (review.process_status !== '已完成' || review.ai_reply.includes('敬上'))

    const backdrop = document.createElement('div')
    backdrop.className = 'modal-backdrop'
    backdrop.innerHTML = `
      <div class="modal" style="max-width:700px">
        <div class="modal-header">
          <h3>評論詳情
            ${isClosed ? '<span class="badge badge-closed" style="margin-left:8px;font-size:12px">已結案</span>' : ''}
          </h3>
          <button class="btn-close" id="modal-close">✕</button>
        </div>
        <div class="modal-body">

          <!-- 基本資訊 -->
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:0 24px">
            <div class="detail-row">
              <div class="detail-label">🏪 門店</div>
              <div class="detail-value">${esc(storeLabel(review))}</div>
            </div>
            <div class="detail-row">
              <div class="detail-label">👤 評論者</div>
              <div class="detail-value">${esc(review.reviewer_name ?? '匿名')}</div>
            </div>
            <div class="detail-row">
              <div class="detail-label">⭐ 星級</div>
              <div class="detail-value">${starsHtml(review.star_rating)}</div>
            </div>
            <div class="detail-row">
              <div class="detail-label">🕐 評論時間</div>
              <div class="detail-value">${fmtDate(review.review_time)}</div>
            </div>
          </div>

          <!-- 評論內容 -->
          <div class="detail-row">
            <div class="detail-label">💬 評論內容</div>
            <div class="detail-value" style="white-space:pre-wrap;background:var(--gray-50);border-radius:6px;padding:12px;border:1px solid var(--gray-100)">${esc(review.review_content ?? '（無文字評論）')}</div>
          </div>

          <!-- AI 建議回覆：有回覆權限的人按按鈕才生成 -->
          ${hasDraft || canDraft ? `
          <div class="detail-row">
            <div class="detail-label" style="display:flex;align-items:center;justify-content:space-between">
              <span>🤖 AI 建議回覆</span>
              ${canDraft ? `<span style="display:flex;gap:8px">
                <button class="btn btn-secondary btn-sm" id="btn-gen-ai">${hasDraft ? '🔄 重新生成' : '✨ 生成 AI 回覆'}</button>
                <button class="btn btn-secondary btn-sm" id="btn-use-ai" ${hasDraft ? '' : 'style="display:none"'}>套用建議</button>
              </span>` : ''}
            </div>
            <div class="ai-reply-box" id="ai-reply-text" style="white-space:pre-wrap">${hasDraft ? esc(review.ai_reply) : '需要時按「生成 AI 回覆」，約 10～20 秒。'}</div>
          </div>
          ` : ''}

          <!-- 已送出的回覆（若有） -->
          ${hasReplied ? `
          <div class="detail-row">
            <div class="detail-label">✅ 已送出的回覆
              <span style="font-weight:400;color:var(--gray-600);margin-left:6px">by ${esc(review.replied_by ?? '')} · ${fmtDate(review.reply_time)}</span>
            </div>
            <div class="info-block success" style="white-space:pre-wrap">${esc(review.reply_content)}</div>
          </div>
          ` : ''}

          <!-- 回覆輸入區（有回覆權限、未結案、且尚未回覆才顯示） -->
          ${canReply && !isClosed && !hasReplied ? `
          <div class="detail-row" id="reply-section">
            <div class="detail-label">✏️ ${hasReplied ? '修改回覆' : '撰寫回覆'}</div>
            <textarea class="reply-textarea" id="modal-reply" rows="5" placeholder="請輸入要發佈到 Google 的回覆內容…">${esc(review.reply_content ?? '')}</textarea>
            <div style="margin-top:6px;font-size:12px;color:var(--gray-600)">
              送出後將直接發佈至 Google，並自動更新狀態為「已回覆」
            </div>
          </div>
          ` : ''}

          <!-- 處理狀態 -->
          <div class="detail-row">
            <div class="detail-label">📌 處理狀態</div>
            ${isClosed
              ? `<span class="badge badge-closed">已結案 · ${fmtDate(review.closed_at)}</span>`
              : `<select class="form-control status-select" id="modal-status" style="width:auto">
                  ${STATUSES.map(s => `<option value="${s}" ${(review.process_status ?? '未處理') === s ? 'selected' : ''}>${s}</option>`).join('')}
                </select>`
            }
          </div>

        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" id="modal-cancel">關閉</button>
          ${!isClosed ? `
            <button class="btn btn-secondary" id="modal-save">儲存狀態</button>
            ${canReply && !hasReplied ? `
            <button class="btn btn-primary" id="modal-send-reply">
              <span id="reply-btn-text">📤 送出回覆至 Google</span>
            </button>
            ` : ''}
          ` : ''}
        </div>
      </div>
    `

    document.body.appendChild(backdrop)
    const close = () => backdrop.remove()

    document.getElementById('modal-close').addEventListener('click', close)
    document.getElementById('modal-cancel').addEventListener('click', close)
    backdrop.addEventListener('click', e => { if (e.target === backdrop) close() })

    // 生成 AI 回覆草稿（只存草稿，不會送到 Google）
    const genBtn = backdrop.querySelector('#btn-gen-ai')
    genBtn?.addEventListener('click', async () => {
      const box = backdrop.querySelector('#ai-reply-text')
      const useBtn = backdrop.querySelector('#btn-use-ai')
      const label = genBtn.textContent
      genBtn.disabled = useBtn.disabled = true
      genBtn.textContent = '生成中…'
      try {
        const res = await apiPost('/api/ai-reply', { reviewId: review.review_id })
        const result = await res.json().catch(() => ({}))
        if (!res.ok || !result.reply) throw new Error(result.error ?? `HTTP ${res.status}`)
        review.ai_reply = result.reply
        box.textContent = result.reply
        useBtn.style.display = ''
        genBtn.textContent = '🔄 重新生成'
        if (!result.saved) toast('草稿已生成，但沒有存檔，關閉視窗後會消失', 'error')
      } catch (err) {
        toast('生成失敗：' + err.message, 'error')
        genBtn.textContent = label
      }
      genBtn.disabled = useBtn.disabled = false
    })

    // 套用 AI 建議到回覆框
    document.getElementById('btn-use-ai')?.addEventListener('click', () => {
      const aiText = review.ai_reply ?? ''
      document.getElementById('modal-reply').value = aiText
      document.getElementById('modal-reply').focus()
    })

    // 僅儲存狀態（不送出 Google）
    document.getElementById('modal-save')?.addEventListener('click', async () => {
      const newStatus = document.getElementById('modal-status').value
      const { error } = await supabase
        .from('google_reviews')
        .update({ process_status: newStatus })
        .eq('id', review.id)
      if (error) {
        toast('更新失敗：' + error.message, 'error')
      } else {
        toast('狀態已更新', 'success')
        close()
        loadReviews()
      }
    })

    // 送出回覆至 Google + 更新 DB
    document.getElementById('modal-send-reply')?.addEventListener('click', async () => {
      const replyText = document.getElementById('modal-reply')?.value?.trim()
      if (!replyText) { toast('請輸入回覆內容', 'error'); return }

      const btn = document.getElementById('modal-send-reply')
      const btnText = document.getElementById('reply-btn-text')
      btn.disabled = true
      btnText.textContent = '送出中…'

      try {
        // 呼叫 Vercel Serverless 送出 Google 回覆
        const res = await apiPost('/api/reply', { reviewId: review.review_id, replyText })

        const result = await res.json()

        if (!res.ok) {
          throw new Error(result.error ?? `HTTP ${res.status}`)
        }

        // 更新 Supabase
        const now = new Date().toISOString()
        const { error: dbErr } = await supabase
          .from('google_reviews')
          .update({
            reply_content:  replyText,
            replied_by:     userEmail,
            reply_time:     now,
            process_status: '已回覆',
          })
          .eq('id', review.id)

        if (dbErr) throw new Error('Google 回覆成功，但 DB 更新失敗：' + dbErr.message)

        toast('回覆已成功發佈至 Google ✅', 'success')
        close()
        loadReviews()
      } catch (err) {
        toast('送出失敗：' + err.message, 'error')
        btn.disabled = false
        btnText.textContent = '📤 送出回覆至 Google'
      }
    })
  }

  loadReviews()
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
