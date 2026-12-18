import { apiPost } from '../lib/api.js'
import { supabase } from '../lib/supabase.js'
import { ROLES, ROLE_LABELS, isAllowedEmail, ALLOWED_DOMAIN } from '../lib/auth.js'
import { loadScopeData, expandScopes, saveUserScopes } from '../lib/scope.js'
import { toast } from '../lib/toast.js'

export function renderAdmin(container, user, roleInfo) {
  const isSuperAdmin  = roleInfo.role === ROLES.SUPER_ADMIN
  const isHeadquarters = roleInfo.role === ROLES.HEADQUARTERS

  if (!isSuperAdmin && !isHeadquarters) {
    container.innerHTML = `
      <div class="page-header"><h2>⚙️ 資料管理</h2></div>
      <div class="page-content">
        <div class="empty-state"><div class="icon">🔒</div><p>此頁面僅限最高管理員與總部存取</p></div>
      </div>
    `
    return
  }

  // 總部只看到「評論匯入」頁籤
  const adminTabs = isSuperAdmin
    ? `<button class="tab-btn active" data-tab="stores">門店管理</button>
        <button class="tab-btn" data-tab="areas">區域管理</button>
        <button class="tab-btn" data-tab="groups">品牌群組</button>
        <button class="tab-btn" data-tab="business">事業群</button>
        <button class="tab-btn" data-tab="users">使用者權限</button>
        <button class="tab-btn" data-tab="import">評論匯入</button>`
    : `<button class="tab-btn active" data-tab="import">評論匯入</button>`

  container.innerHTML = `
    <div class="page-header"><h2>⚙️ 資料管理</h2></div>
    <div class="page-content">
      <div class="tabs">${adminTabs}</div>
      <div id="tab-content"></div>
    </div>
  `

  container.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      container.querySelectorAll('.tab-btn').forEach(t => t.classList.remove('active'))
      btn.classList.add('active')
      loadTab(btn.dataset.tab)
    })
  })

  loadTab(isSuperAdmin ? 'stores' : 'import')
}

async function loadTab(tab) {
  const content = document.getElementById('tab-content')
  content.innerHTML = '<div class="loading"><div class="spinner"></div> 載入中…</div>'
  const handlers = { stores, areas, groups, business, users, import: importReviews }
  if (handlers[tab]) await handlers[tab](content)
}

// ── Stores ──
async function stores(content) {
  const [{ data: googleGroups }, { data: areaList }, { data: bgList }, { data: rows, error }, { data: locations }] =
    await Promise.all([
      supabase.from('google_group').select('id, group_name, business_group_id'),
      supabase.from('areas').select('id, area_name'),
      supabase.from('business_groups').select('id, business_group_name'),
      supabase.from('stores').select(`
        id, store_name, location_id, group_id, area_id, is_active, prev_store_id,
        google_group(id, group_name, business_group_id),
        areas(id, area_name)
      `).order('id'),
      supabase.from('review_locations').select('location_id, latest_name, review_count'),
    ])

  if (error) { content.innerHTML = errHtml(error); return }

  const bgName = Object.fromEntries((bgList ?? []).map(b => [b.id, b.business_group_name]))
  const byId   = Object.fromEntries(rows.map(r => [r.id, r]))
  const replacedBy = Object.fromEntries(rows.filter(r => r.prev_store_id).map(r => [r.prev_store_id, r]))

  // 評論中出現、但還沒有門店使用其代碼的 Google 門店
  const locByCode    = Object.fromEntries((locations ?? []).map(l => [l.location_id, l]))
  const usedCodes    = new Set(rows.map(r => r.location_id).filter(Boolean))
  const unregistered = (locations ?? [])
    .filter(l => !usedCodes.has(l.location_id))
    .sort((a, b) => b.review_count - a.review_count)

  const unregisteredHtml = unregistered.length ? `
    <div class="info-block highlight" style="margin-bottom:16px;font-size:13px">
      <div style="font-weight:600;margin-bottom:8px">⚠️ 有 ${unregistered.length} 間 Google 門店的評論還沒有對應的門店，登記後才能在門店與品牌篩選中選到</div>
      ${unregistered.map(l => `
        <div style="display:flex;align-items:center;gap:8px;padding:4px 0">
          <span style="flex:1">${esc(l.latest_name)}
            <span style="color:var(--gray-600)">（${l.review_count} 筆評論・代碼 ${esc(l.location_id)}）</span></span>
          <button class="btn btn-secondary btn-sm btn-register-loc" data-code="${esc(l.location_id)}">登記</button>
        </div>`).join('')}
    </div>` : ''

  const note = r => {
    const parts = []
    if (r.prev_store_id && byId[r.prev_store_id]) parts.push(`換碼前：代碼 ${esc(byId[r.prev_store_id].location_id ?? '—')}`)
    if (replacedBy[r.id]) parts.push(`已換碼為 ${esc(replacedBy[r.id].location_id ?? '—')}`)
    return parts.length ? `<div style="font-size:12px;color:var(--gray-600)">${parts.join('・')}</div>` : ''
  }

  content.innerHTML = `
    ${unregisteredHtml}
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-store">＋ 新增門店</button>
    </div>
    <div class="table-wrap"><div class="table-scroll"><table>
      <thead><tr>
        <th>門店名稱</th><th>門店代碼</th><th>品牌</th><th>事業群</th><th>區域</th><th>操作</th>
      </tr></thead>
      <tbody>
        ${rows.map(r => `<tr${r.is_active === false ? ' style="color:var(--gray-600)"' : ''}>
          <td>${esc(r.store_name)}${r.is_active === false
            ? ' <span class="badge" style="background:var(--gray-100);color:var(--gray-800)">停用</span>' : ''}${note(r)}</td>
          <td style="font-size:12px">${codeCell(r.location_id, locByCode)}</td>
          <td>${esc(r.google_group?.group_name ?? '—')}</td>
          <td>${esc(bgName[r.google_group?.business_group_id] ?? '—')}</td>
          <td>${esc(r.areas?.area_name ?? '—')}</td>
          <td><button class="btn btn-secondary btn-sm btn-edit-store" data-id="${r.id}">編輯</button></td>
        </tr>`).join('')}
      </tbody>
    </table></div></div>
  `

  const lists = { googleGroups, areaList, unregistered, locByCode, rows }
  document.getElementById('btn-add-store').addEventListener('click', () => storeModal(null, lists))
  content.querySelectorAll('.btn-edit-store').forEach(btn =>
    btn.addEventListener('click', () => storeModal(byId[btn.dataset.id], lists)))
  content.querySelectorAll('.btn-register-loc').forEach(btn =>
    btn.addEventListener('click', () => {
      const loc = locByCode[btn.dataset.code]
      storeModal(null, lists, { store_name: loc.latest_name, location_id: loc.location_id })
    }))
}

function codeCell(code, locByCode) {
  if (!code) return '<span style="color:#b71c1c">未設定</span>'
  const loc = locByCode[code]
  if (!loc) return `${esc(code)}<div style="color:var(--gray-600)">尚無評論</div>`
  return `${esc(code)}<div style="color:var(--gray-600)">Google：${esc(loc.latest_name)}</div>`
}

function storeModal(row, { googleGroups, areaList, unregistered, locByCode, rows }, prefill = null) {
  const isEdit = !!row
  const init   = row ?? prefill ?? {}
  // 可選為「換碼前舊門店」的：自己以外、且尚未被其他門店指定的
  const takenPrev = new Set(rows.filter(r => r.prev_store_id && r.id !== row?.id).map(r => r.prev_store_id))
  const prevOptions = rows.filter(r => r.id !== row?.id && !takenPrev.has(r.id))

  showModal(isEdit ? '編輯門店' : '新增門店', `
    <div class="form-group">
      <label class="form-label">門店名稱 *</label>
      <input class="form-input" id="m-store-name" value="${esc(init.store_name ?? '')}" />
      <div style="font-size:12px;color:var(--gray-600);margin-top:4px">顯示用名稱，可自由修改，不影響評論對應</div>
    </div>
    <div class="form-group">
      <label class="form-label">門店代碼（Google 門店 ID）</label>
      <input class="form-input" id="m-location-id" list="m-location-options" value="${esc(init.location_id ?? '')}" placeholder="從清單選擇尚未登記的 Google 門店" />
      <datalist id="m-location-options">
        ${unregistered.map(l => `<option value="${esc(l.location_id)}">${esc(l.latest_name)}</option>`).join('')}
      </datalist>
      <div style="font-size:12px;color:var(--gray-600);margin-top:4px">評論依此代碼對應門店；未設定代碼的門店不會顯示任何評論</div>
    </div>
    <div class="form-grid">
      <div class="form-group">
        <label class="form-label">品牌</label>
        <select class="form-input" id="m-group-id">
          <option value="">—</option>
          ${(googleGroups ?? []).map(g => `<option value="${g.id}" ${init.group_id == g.id ? 'selected' : ''}>${esc(g.group_name)}</option>`).join('')}
        </select>
        <div style="font-size:12px;color:var(--gray-600);margin-top:4px">事業群依品牌自動帶入</div>
      </div>
      <div class="form-group">
        <label class="form-label">區域</label>
        <select class="form-input" id="m-area-id">
          <option value="">—</option>
          ${(areaList ?? []).map(a => `<option value="${a.id}" ${init.area_id == a.id ? 'selected' : ''}>${esc(a.area_name)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">換碼前的舊門店</label>
      <select class="form-input" id="m-prev-id">
        <option value="">— 無 —</option>
        ${prevOptions.map(r => `<option value="${r.id}" ${init.prev_store_id == r.id ? 'selected' : ''}>${esc(r.store_name)}（代碼 ${esc(r.location_id ?? '未設定')}）</option>`).join('')}
      </select>
      <div style="font-size:12px;color:var(--gray-600);margin-top:4px">Google 門店換了代碼時指定舊門店，可見範圍會把舊代碼的評論一起算進來</div>
    </div>
    <div class="form-group">
      <label style="display:flex;align-items:center;gap:8px;font-size:14px">
        <input type="checkbox" id="m-is-active" ${init.is_active === false ? '' : 'checked'} /> 營業中
      </label>
      <div style="font-size:12px;color:var(--gray-600);margin-top:4px">取消勾選即為停用：評論仍保留，篩選選單會排到最後並標示「停用」</div>
    </div>
  `, async () => {
    const name = document.getElementById('m-store-name').value.trim()
    if (!name) { toast('門店名稱必填', 'error'); return false }

    const locationId = document.getElementById('m-location-id').value.trim() || null
    if (locationId && !locByCode[locationId] && !confirm('目前沒有任何評論使用這個門店代碼，確定要儲存嗎？')) return false

    const payload = {
      store_name: name,
      location_id: locationId,
      group_id: document.getElementById('m-group-id').value || null,
      area_id: document.getElementById('m-area-id').value || null,
      prev_store_id: document.getElementById('m-prev-id').value || null,
      is_active: document.getElementById('m-is-active').checked,
    }

    const { error } = isEdit
      ? await supabase.from('stores').update(payload).eq('id', row.id)
      : await supabase.from('stores').insert(payload)
    if (error) { toast((isEdit ? '更新' : '新增') + '失敗：' + error.message, 'error'); return false }

    toast(isEdit ? '門店已更新' : '門店已新增', 'success')
    loadTab('stores')
  })
}

// ── Areas ──
async function areas(content) {
  const [{ data: rows, error }, { data: storeRows }] = await Promise.all([
    supabase.from('areas').select('id, area_name').order('id'),
    supabase.from('stores').select('area_id, is_active'),
  ])
  if (error) { content.innerHTML = errHtml(error); return }

  const countBy = {}
  for (const s of storeRows ?? []) if (s.is_active !== false && s.area_id) countBy[s.area_id] = (countBy[s.area_id] ?? 0) + 1
  const noArea = (storeRows ?? []).filter(s => s.is_active !== false && !s.area_id).length

  content.innerHTML = `
    <div class="info-block highlight" style="margin-bottom:12px;font-size:13px">
      💡 誰可以看哪些區域，請到「使用者權限」勾選可見範圍。${noArea ? `目前有 <strong>${noArea}</strong> 家營業中門店尚未設定區域，請到「門店管理」補上。` : ''}
    </div>
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-area">＋ 新增區域</button>
    </div>
    <div class="table-wrap"><div class="table-scroll"><table>
      <thead><tr><th>區域名稱</th><th>營業中門店</th><th>操作</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${esc(r.area_name)}</td>
        <td>${countBy[r.id] ?? 0} 家</td>
        <td><button class="btn btn-secondary btn-sm btn-edit-area" data-id="${r.id}">編輯</button></td>
      </tr>`).join('')}</tbody>
    </table></div></div>
  `

  document.getElementById('btn-add-area').addEventListener('click', () => nameModal('區域', 'areas', 'area_name', null))
  content.querySelectorAll('.btn-edit-area').forEach(btn =>
    btn.addEventListener('click', () => nameModal('區域', 'areas', 'area_name', rows.find(r => r.id == btn.dataset.id))))
}

// ── Business Groups ──
async function business(content) {
  const [{ data: rows, error }, { data: brands }] = await Promise.all([
    supabase.from('business_groups').select('id, business_group_name').order('id'),
    supabase.from('google_group').select('id, group_name, business_group_id').order('id'),
  ])
  if (error) { content.innerHTML = errHtml(error); return }

  const unassigned = (brands ?? []).filter(b => !b.business_group_id)
  content.innerHTML = `
    <div class="info-block highlight" style="margin-bottom:12px;font-size:13px">
      💡 品牌歸屬哪個事業群，請到「品牌群組」設定；誰可以看哪個事業群，請到「使用者權限」勾選可見範圍。
      ${unassigned.length ? `<br>尚未指定事業群的品牌：${unassigned.map(b => esc(b.group_name)).join('、')}` : ''}
    </div>
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-bg">＋ 新增事業群</button>
    </div>
    <div class="table-wrap"><div class="table-scroll"><table>
      <thead><tr><th>事業群名稱</th><th>旗下品牌</th><th>操作</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${esc(r.business_group_name)}</td>
        <td>${(brands ?? []).filter(b => b.business_group_id === r.id).map(b => esc(b.group_name)).join('、') || '—'}</td>
        <td><button class="btn btn-secondary btn-sm btn-edit-bg" data-id="${r.id}">編輯</button></td>
      </tr>`).join('')}</tbody>
    </table></div></div>
  `

  document.getElementById('btn-add-bg').addEventListener('click', () => nameModal('事業群', 'business_groups', 'business_group_name', null))
  content.querySelectorAll('.btn-edit-bg').forEach(btn =>
    btn.addEventListener('click', () => nameModal('事業群', 'business_groups', 'business_group_name', rows.find(r => r.id == btn.dataset.id))))
}

// 區域、事業群只有名稱可編輯
function nameModal(label, table, column, row) {
  const isEdit = !!row
  const tab = table === 'areas' ? 'areas' : 'business'
  showModal(isEdit ? `編輯${label}` : `新增${label}`, `
    <div class="form-group">
      <label class="form-label">${label}名稱 *</label>
      <input class="form-input" id="m-name" value="${esc(row?.[column] ?? '')}" />
    </div>
  `, async () => {
    const name = document.getElementById('m-name').value.trim()
    if (!name) { toast(`${label}名稱必填`, 'error'); return false }
    const { error } = isEdit
      ? await supabase.from(table).update({ [column]: name }).eq('id', row.id)
      : await supabase.from(table).insert({ [column]: name })
    if (error) { toast('儲存失敗：' + error.message, 'error'); return false }
    toast(isEdit ? `${label}已更新` : `${label}已新增`, 'success')
    loadTab(tab)
  })
}

// ── Google Groups（品牌）──
async function groups(content) {
  const [{ data: rows, error }, { data: bgList }] = await Promise.all([
    supabase.from('google_group').select('*').order('id'),
    supabase.from('business_groups').select('id, business_group_name').order('id'),
  ])
  if (error) { content.innerHTML = errHtml(error); return }
  const bgName = Object.fromEntries((bgList ?? []).map(b => [b.id, b.business_group_name]))

  content.innerHTML = `
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-group">＋ 新增品牌</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>ID</th><th>品牌名稱</th><th>事業群</th><th>建立時間</th><th>操作</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${r.id}</td><td>${esc(r.group_name)}</td>
        <td>${r.business_group_id ? esc(bgName[r.business_group_id] ?? '—') : '<span style="color:#b71c1c">未指定</span>'}</td>
        <td>${fmtDate(r.created_at)}</td>
        <td><button class="btn btn-secondary btn-sm btn-edit-group" data-id="${r.id}">編輯</button></td>
      </tr>`).join('')}</tbody>
    </table></div>
  `

  document.getElementById('btn-add-group').addEventListener('click', () => groupModal(null, bgList ?? []))
  content.querySelectorAll('.btn-edit-group').forEach(btn =>
    btn.addEventListener('click', () => groupModal(rows.find(r => r.id == btn.dataset.id), bgList ?? [])))
}

function groupModal(row, bgList) {
  const isEdit = !!row
  showModal(isEdit ? '編輯品牌' : '新增品牌', `
    <div class="form-group">
      <label class="form-label">品牌名稱 *</label>
      <input class="form-input" id="m-group-name" value="${esc(row?.group_name ?? '')}" />
    </div>
    <div class="form-group">
      <label class="form-label">事業群</label>
      <select class="form-input" id="m-group-bg">
        <option value="">— 未指定 —</option>
        ${bgList.map(b => `<option value="${b.id}" ${row?.business_group_id == b.id ? 'selected' : ''}>${esc(b.business_group_name)}</option>`).join('')}
      </select>
      <div style="font-size:12px;color:var(--gray-600);margin-top:4px">旗下門店自動歸入此事業群</div>
    </div>
  `, async () => {
    const name = document.getElementById('m-group-name').value.trim()
    if (!name) { toast('品牌名稱必填', 'error'); return false }
    const payload = { group_name: name, business_group_id: document.getElementById('m-group-bg').value || null }
    const { error } = isEdit
      ? await supabase.from('google_group').update(payload).eq('id', row.id)
      : await supabase.from('google_group').insert(payload)
    if (error) { toast('儲存失敗：' + error.message, 'error'); return false }
    toast(isEdit ? '品牌已更新' : '品牌已新增', 'success')
    loadTab('groups')
  })
}

// ── Users ──
const USER_ROLES = ['store', 'area_manager', 'group_manager', 'headquarters', 'super_admin']

async function users(content) {
  const [{ data: rows, error }, { data: scopeRows, error: scopeErr }, scopeData] = await Promise.all([
    supabase.from('user_roles').select('*').order('id'),
    supabase.from('user_scopes').select('email, scope_type, scope_value'),
    loadScopeData().catch(e => e),
  ])
  if (error) { content.innerHTML = errHtml(error); return }
  if (scopeErr || scopeData instanceof Error) {
    content.innerHTML = errHtml({ message: '找不到可見範圍資料表，請先執行 supabase_migration_v13.sql' })
    return
  }

  const scopesByEmail = {}
  for (const r of scopeRows) (scopesByEmail[r.email] ??= []).push({ type: r.scope_type, value: r.scope_value })
  const superAdmins = rows.filter(r => r.role === ROLES.SUPER_ADMIN).length

  content.innerHTML = `
    <div class="info-block highlight" style="margin-bottom:12px;font-size:13px">
      💡 角色決定可使用的功能；可見門店由「可見範圍」勾選決定（多項取聯集）。最高管理員一律可看全集團。<br>@gyen.com.tw 帳號第一次用 Google 登入會自動註冊，出現在此清單後再勾選可見範圍即可開通。
    </div>
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-user">＋ 新增帳號</button>
    </div>
    <div class="table-wrap"><div class="table-scroll"><table>
      <thead><tr><th>信箱</th><th>角色</th><th>可見範圍</th><th>Google 回覆</th><th>操作</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${esc(r.email)}${isAllowedEmail(r.email) ? '' : '<div style="font-size:12px;color:#b71c1c">非公司信箱，無法用 Google 登入</div>'}</td>
        <td><span class="badge" style="background:var(--gray-100);color:var(--gray-800)">${ROLE_LABELS[r.role] ?? r.role}</span></td>
        <td style="font-size:13px">${scopeSummary(r.role === ROLES.SUPER_ADMIN ? [{ type: 'ALL' }] : scopesByEmail[r.email] ?? [], scopeData)}</td>
        <td>${r.can_reply
          ? '<span class="badge badge-replied">✓ 開啟</span>'
          : '<span class="badge badge-closed">✗ 關閉</span>'}</td>
        <td style="white-space:nowrap">
          <button class="btn btn-secondary btn-sm btn-edit-user" data-id="${r.id}">編輯</button>
          <button class="btn btn-danger btn-sm btn-del-user" data-id="${r.id}" style="margin-left:4px">刪除</button>
        </td>
      </tr>`).join('')}</tbody>
    </table></div></div>
  `

  const open = row => userModal(row, scopesByEmail[row?.email] ?? [], scopeData, superAdmins)
  document.getElementById('btn-add-user').addEventListener('click', () => open(null))
  content.querySelectorAll('.btn-edit-user').forEach(btn =>
    btn.addEventListener('click', () => open(rows.find(r => r.id == btn.dataset.id))))
  content.querySelectorAll('.btn-del-user').forEach(btn =>
    btn.addEventListener('click', async () => {
      const row = rows.find(r => r.id == btn.dataset.id)
      if (row.role === ROLES.SUPER_ADMIN && superAdmins <= 1) { toast('不能刪除最後一位最高管理員', 'error'); return }
      if (!confirm(`確定要刪除帳號 ${row.email}？`)) return
      const { error } = await supabase.from('user_roles').delete().eq('id', row.id)
      if (error) { toast('刪除失敗：' + error.message, 'error'); return }
      await supabase.from('user_scopes').delete().eq('email', row.email)
      toast('帳號已刪除', 'success'); loadTab('users')
    }))
}

// 表格中的範圍摘要
function scopeSummary(scopes, data) {
  if (scopes.some(s => s.type === 'ALL')) return '<strong>全集團</strong>'
  if (!scopes.length) return '<span style="color:#b71c1c">未設定（看不到資料）</span>'
  const name = {
    business_group: id => data.businessGroups.find(b => String(b.id) === id)?.business_group_name,
    brand:          id => data.brands.find(b => String(b.id) === id)?.group_name,
    area:           id => data.areas.find(a => String(a.id) === id)?.area_name,
  }
  const labels = scopes.filter(s => name[s.type]).map(s => name[s.type](String(s.value)) ?? `（已刪除 ${s.value}）`)
  const storeCount = scopes.filter(s => s.type === 'store').length
  if (storeCount) labels.push(`${storeCount} 家指定門店`)
  const { entities } = expandScopes(scopes, data)
  return `${esc(labels.join('、'))}<div style="font-size:12px;color:var(--gray-600)">共 ${entities.length} 家</div>`
}

function userModal(row, initialScopes, data, superAdmins) {
  const isEdit = !!row
  let scopes = initialScopes.map(s => ({ type: s.type, value: s.value == null ? null : String(s.value) }))

  showModal(isEdit ? '編輯帳號' : '新增帳號', `
    <div class="form-grid">
      <div class="form-group">
        <label class="form-label">信箱 *</label>
        <input class="form-input" id="m-email" type="text" value="${esc(row?.email ?? '')}" placeholder="name@gyen.com.tw" />
      </div>
      <div class="form-group">
        <label class="form-label">角色 *</label>
        <select class="form-input" id="m-role">
          ${USER_ROLES.map(r => `<option value="${r}" ${row?.role === r ? 'selected' : ''}>${ROLE_LABELS[r]}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-group">
      <label style="display:flex;align-items:center;gap:10px;font-size:14px">
        <label class="toggle-switch">
          <input type="checkbox" id="m-can-reply" ${row?.can_reply ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
        Google 回覆功能
      </label>
      <div style="font-size:12px;color:var(--gray-600);margin-top:4px">開啟後，該帳號可在評論詳情中送出 Google 回覆（只限可見範圍內的門店）</div>
    </div>
    <div class="form-group">
      <div class="scope-head">
        <span class="form-label" style="margin:0">可見範圍</span>
        <span id="scope-count"></span>
      </div>
      <div id="scope-tree" class="scope-tree"></div>
    </div>
  `, async () => {
    const email = document.getElementById('m-email').value.trim()
    const role  = document.getElementById('m-role').value
    if (!email) { toast('信箱必填', 'error'); return false }
    if (!isAllowedEmail(email) && !confirm(`${email} 不是 @${ALLOWED_DOMAIN} 帳號，無法用 Google 登入。仍要儲存嗎？`)) return false
    const renamed = isEdit && email !== row.email
    if (renamed) {
      const { data: dup } = await supabase.from('user_roles').select('id').eq('email', email).neq('id', row.id)
      if (dup?.length) { toast('這個信箱已經有帳號了', 'error'); return false }
    }
    if (isEdit && row.role === ROLES.SUPER_ADMIN && role !== ROLES.SUPER_ADMIN && superAdmins <= 1) {
      toast('不能把最後一位最高管理員改成其他角色', 'error'); return false
    }
    const payload = {
      email, role,
      can_reply:  document.getElementById('m-can-reply').checked,
      updated_at: new Date().toISOString(),
    }
    const { error } = isEdit
      ? await supabase.from('user_roles').update(payload).eq('id', row.id)
      : await supabase.from('user_roles').insert(payload)
    if (error) { toast('儲存失敗：' + error.message, 'error'); return false }
    try {
      await saveUserScopes(email, scopes)
      if (renamed) await saveUserScopes(row.email, [])
    }
    catch (e) { toast('可見範圍儲存失敗：' + e.message, 'error'); return false }
    toast(isEdit ? '帳號已更新' : '帳號已新增', 'success')
    loadTab('users')
  }, () => {
    document.querySelector('.modal').classList.add('modal-wide')
    const treeEl  = document.getElementById('scope-tree')
    const countEl = document.getElementById('scope-count')
    const roleEl  = document.getElementById('m-role')
    const openState = new Set()   // 記住展開的節點，重繪後維持

    const has = (type, v) => scopes.some(s => s.type === type && s.value === (v == null ? null : String(v)))
    const toggle = (type, v) => {
      const val = v == null ? null : String(v)
      scopes = has(type, val)
        ? scopes.filter(s => !(s.type === type && s.value === val))
        : type === 'ALL' ? [{ type, value: null }]
        : [...scopes.filter(s => s.type !== 'ALL'), { type, value: val }]
      render()
    }
    const box = (type, v, text, covered = false) => `
      <label class="scope-box${covered ? ' covered' : ''}">
        <input type="checkbox" data-type="${type}" data-value="${v ?? ''}" ${covered || has(type, v) ? 'checked' : ''} ${covered ? 'disabled' : ''} />
        <span>${text}</span>
      </label>`
    const details = (key, summary, body) => `
      <details data-key="${key}" ${openState.has(key) ? 'open' : ''}><summary>${summary}</summary><div class="scope-children">${body}</div></details>`

    const render = () => {
      const isSuper = roleEl.value === ROLES.SUPER_ADMIN
      const all = isSuper || has('ALL')
      const { entities, codes } = expandScopes(isSuper ? [{ type: 'ALL' }] : scopes, data)
      countEl.innerHTML = all
        ? '可見 <strong>全集團</strong>'
        : `可見門店 <strong>${entities.length}</strong> 家 <span style="color:var(--gray-600)">（含換碼前共 ${codes.size} 個代碼）</span>`

      if (isSuper) {
        treeEl.innerHTML = '<div class="scope-note">最高管理員一律可看全集團</div>'
        return
      }
      if (all) {
        treeEl.innerHTML = box('ALL', null, '<strong>全集團</strong>')
        return
      }

      const entityLabel = e => `${esc(e.name)} <span class="scope-code">（${e.codes.map(esc).join(' / ') || '未設定代碼'}）</span>${e.active ? '' : ' <span class="scope-off">停用</span>'}`
      const brandNode = (b, gOn) => {
        const list = data.entities.filter(e => e.brandId === b.id)
        if (!list.length) return ''
        const bOn = gOn || has('brand', b.id)
        return details(`b${b.id}`, box('brand', b.id, `${esc(b.group_name)}（${list.length} 家）`, gOn),
          list.map(e => box('store', e.id, entityLabel(e), bOn)).join(''))
      }

      const groupsHtml = data.businessGroups.map(g => {
        const brands = data.brands.filter(b => b.business_group_id === g.id)
        const body = brands.map(b => brandNode(b, has('business_group', g.id))).join('')
        if (!body) return ''
        return details(`g${g.id}`, box('business_group', g.id, esc(g.business_group_name)), body)
      }).join('')

      const orphanBrands = data.brands.filter(b => !b.business_group_id || !data.businessGroups.some(g => g.id === b.business_group_id))
      const orphanBody = orphanBrands.map(b => brandNode(b, false)).join('')
        + data.entities.filter(e => e.brandId == null).map(e => box('store', e.id, entityLabel(e))).join('')
      const orphanHtml = orphanBody ? details('g-none', '<span class="scope-muted">未分事業群</span>', orphanBody) : ''

      treeEl.innerHTML = `
        ${box('ALL', null, '<strong>全集團</strong>')}
        ${groupsHtml}${orphanHtml}
        <div class="scope-areas">
          <div class="scope-muted" style="width:100%">區域</div>
          ${data.areas.map(a => box('area', a.id, esc(a.area_name))).join('')}
        </div>`
    }

    treeEl.addEventListener('change', e => {
      const t = e.target
      if (t.matches('input[type=checkbox][data-type]')) toggle(t.dataset.type, t.dataset.value === '' ? null : t.dataset.value)
    })
    treeEl.addEventListener('toggle', e => {
      const key = e.target.dataset?.key
      if (key) e.target.open ? openState.add(key) : openState.delete(key)
    }, true)
    roleEl.addEventListener('change', render)
    render()
  })
}

// ── Import Reviews（從 Google Sheet 匯入評論）──
const REVIEW_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1O_VO757PAt7NDWbhNMAL7_b4WxkICJqH4KuKXND2S2U/edit?gid=0'

async function importReviews(content) {
  const [{ count }, { data: latestRows }] = await Promise.all([
    supabase.from('google_reviews').select('id', { count: 'exact', head: true }),
    supabase.from('google_reviews').select('review_time').order('review_time', { ascending: false }).limit(1),
  ])
  const latest = latestRows?.[0]?.review_time

  content.innerHTML = `
    <div class="info-block highlight" style="margin-bottom:16px;font-size:13px">
      💡 從 <a href="${REVIEW_SHEET_URL}" target="_blank" rel="noopener">「Google評論」試算表</a>
      匯入評論到資料庫。已存在的評論（相同評論ID）會自動跳過，不會覆蓋網站上的處理狀態與回覆紀錄。
    </div>

    <div class="table-wrap" style="padding:20px;margin-bottom:16px">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        <div>
          <div style="font-size:12px;color:var(--gray-600);margin-bottom:4px">資料庫目前評論數</div>
          <div style="font-size:24px;font-weight:600" id="stat-count">${count ?? '—'}</div>
        </div>
        <div>
          <div style="font-size:12px;color:var(--gray-600);margin-bottom:4px">最新評論時間</div>
          <div style="font-size:24px;font-weight:600" id="stat-latest">${latest ? fmtDate(latest) : '—'}</div>
        </div>
      </div>
    </div>

    <div style="display:flex;align-items:center;gap:12px">
      <button class="btn btn-primary" id="btn-import">📥 開始匯入</button>
      <span id="import-status" style="font-size:13px;color:var(--gray-600)"></span>
    </div>
    <div id="import-result" style="margin-top:16px"></div>
  `

  const btn       = document.getElementById('btn-import')
  const statusEl  = document.getElementById('import-status')
  const resultEl  = document.getElementById('import-result')

  btn.addEventListener('click', async () => {
    btn.disabled = true
    statusEl.textContent = '匯入中，請稍候…（資料量大時約需數十秒）'
    resultEl.innerHTML = ''

    try {
      const res = await apiPost('/api/import-reviews')
      const result = await res.json()
      if (!res.ok) throw new Error(result.error ?? `HTTP ${res.status}`)

      resultEl.innerHTML = `
        <div class="info-block success" style="font-size:14px">
          ✅ 匯入完成：Sheet 共 <strong>${result.total}</strong> 筆，
          新增 <strong>${result.inserted}</strong> 筆，
          跳過（已存在）<strong>${result.skipped}</strong> 筆
          ${result.invalid ? `，格式異常 ${result.invalid} 筆` : ''}
        </div>
      `
      toast(`匯入完成，新增 ${result.inserted} 筆評論`, 'success')
      statusEl.textContent = ''
      btn.disabled = false

      // 重新整理統計數字（保留結果訊息）
      const [{ count: newCount }, { data: newLatestRows }] = await Promise.all([
        supabase.from('google_reviews').select('id', { count: 'exact', head: true }),
        supabase.from('google_reviews').select('review_time').order('review_time', { ascending: false }).limit(1),
      ])
      const statCount  = document.getElementById('stat-count')
      const statLatest = document.getElementById('stat-latest')
      if (statCount)  statCount.textContent = newCount ?? '—'
      if (statLatest) statLatest.textContent = newLatestRows?.[0]?.review_time ? fmtDate(newLatestRows[0].review_time) : '—'
    } catch (err) {
      resultEl.innerHTML = `
        <div class="info-block" style="font-size:14px;background:#fdecea;border:1px solid #f5c6cb;color:#b71c1c">
          ⚠️ 匯入失敗：${esc(err.message)}
        </div>
      `
      toast('匯入失敗：' + err.message, 'error')
      statusEl.textContent = ''
      btn.disabled = false
    }
  })
}

// ── Helpers ──
function showModal(title, bodyHtml, onSave, afterRender) {
  const backdrop = document.createElement('div')
  backdrop.className = 'modal-backdrop'
  backdrop.innerHTML = `
    <div class="modal">
      <div class="modal-header">
        <h3>${title}</h3>
        <button class="btn-close" id="modal-close">✕</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="modal-cancel">取消</button>
        <button class="btn btn-primary" id="modal-save">儲存</button>
      </div>
    </div>
  `
  document.body.appendChild(backdrop)
  const close = () => backdrop.remove()
  document.getElementById('modal-close').addEventListener('click', close)
  document.getElementById('modal-cancel').addEventListener('click', close)
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close() })
  document.getElementById('modal-save').addEventListener('click', async () => {
    const result = await onSave()
    if (result !== false) close()
  })
  if (afterRender) afterRender()
}

function fmtDate(ts) {
  if (!ts) return '—'
  return new Date(ts).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })
}

function errHtml(error) {
  return `<div class="empty-state"><div class="icon">⚠️</div><p>載入失敗：${error.message}</p></div>`
}

function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
