import { supabase } from '../lib/supabase.js'
import { ROLES } from '../lib/auth.js'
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
      supabase.from('google_group').select('id, group_name'),
      supabase.from('areas').select('id, area_name'),
      supabase.from('business_groups').select('id, business_group_name'),
      supabase.from('stores').select(`
        id, store_name, location_id, group_id, area_id, business_group_id, is_active,
        google_group(id, group_name),
        areas(id, area_name),
        business_groups(id, business_group_name),
        store_members(id, name, email)
      `).order('id'),
      supabase.from('review_locations').select('location_id, latest_name, review_count'),
    ])

  if (error) { content.innerHTML = errHtml(error); return }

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

  content.innerHTML = `
    ${unregisteredHtml}
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-store">＋ 新增門店</button>
    </div>
    <div class="table-wrap"><div class="table-scroll"><table>
      <thead><tr>
        <th>門店名稱</th><th>門店代碼</th><th>品牌</th><th>區域</th><th>事業群</th><th>門店人員</th><th>操作</th>
      </tr></thead>
      <tbody>
        ${rows.map(r => `<tr${r.is_active === false ? ' style="color:var(--gray-600)"' : ''}>
          <td>${esc(r.store_name)}${r.is_active === false
            ? ' <span class="badge" style="background:var(--gray-100);color:var(--gray-800)">停用</span>' : ''}</td>
          <td style="font-size:12px">${codeCell(r.location_id, locByCode)}</td>
          <td>${esc(r.google_group?.group_name ?? '—')}</td>
          <td>${esc(r.areas?.area_name ?? '—')}</td>
          <td>${esc(r.business_groups?.business_group_name ?? '—')}</td>
          <td>${(r.store_members ?? []).map(m =>
            `<div style="font-size:12px">${esc(m.name)} <span style="color:var(--gray-600)">${esc(m.email)}</span></div>`
          ).join('') || '—'}</td>
          <td><button class="btn btn-secondary btn-sm btn-edit-store" data-id="${r.id}">編輯</button></td>
        </tr>`).join('')}
      </tbody>
    </table></div></div>
  `

  const lists = { googleGroups, areaList, bgList, unregistered, locByCode }
  document.getElementById('btn-add-store').addEventListener('click', () => storeModal(null, lists))
  content.querySelectorAll('.btn-edit-store').forEach(btn =>
    btn.addEventListener('click', () => storeModal(rows.find(r => r.id == btn.dataset.id), lists)))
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

function storeModal(row, { googleGroups, areaList, bgList, unregistered, locByCode }, prefill = null) {
  const isEdit = !!row
  const init   = row ?? prefill ?? {}
  let pendingMembers = (row?.store_members ?? []).map(m => ({ ...m }))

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
        <label class="form-label">品牌群組</label>
        <select class="form-input" id="m-group-id">
          <option value="">—</option>
          ${(googleGroups ?? []).map(g => `<option value="${g.id}" ${init.group_id == g.id ? 'selected' : ''}>${esc(g.group_name)}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">區域</label>
        <select class="form-input" id="m-area-id">
          <option value="">—</option>
          ${(areaList ?? []).map(a => `<option value="${a.id}" ${row?.area_id == a.id ? 'selected' : ''}>${esc(a.area_name)}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">事業群</label>
        <select class="form-input" id="m-bg-id">
          <option value="">—</option>
          ${(bgList ?? []).map(b => `<option value="${b.id}" ${row?.business_group_id == b.id ? 'selected' : ''}>${esc(b.business_group_name)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-group">
      <label style="display:flex;align-items:center;gap:8px;font-size:14px">
        <input type="checkbox" id="m-is-active" ${init.is_active === false ? '' : 'checked'} /> 營業中
      </label>
      <div style="font-size:12px;color:var(--gray-600);margin-top:4px">取消勾選即為停用：評論仍保留，篩選選單會排到最後並標示「停用」</div>
    </div>
    <div class="form-group">
      <label class="form-label">門店人員（可多人）</label>
      <div id="mgr-list" style="margin-bottom:8px"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input class="form-input" id="new-mgr-name" placeholder="姓名" style="flex:1;min-width:100px" />
        <input class="form-input" id="new-mgr-email" placeholder="信箱" type="email" style="flex:2;min-width:160px" />
        <button class="btn btn-secondary btn-sm" id="btn-add-mgr">新增</button>
      </div>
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
      business_group_id: document.getElementById('m-bg-id').value || null,
      is_active: document.getElementById('m-is-active').checked,
    }

    let storeId = row?.id
    if (isEdit) {
      const { error } = await supabase.from('stores').update(payload).eq('id', storeId)
      if (error) { toast('更新失敗：' + error.message, 'error'); return false }
    } else {
      const { data, error } = await supabase.from('stores').insert(payload).select('id').single()
      if (error) { toast('新增失敗：' + error.message, 'error'); return false }
      storeId = data.id
    }

    await supabase.from('store_members').delete().eq('store_id', storeId)
    if (pendingMembers.length > 0) {
      const { error } = await supabase.from('store_members').insert(
        pendingMembers.map(m => ({ store_id: storeId, name: m.name || m.manager_name || '', email: m.email || m.manager_email }))
      )
      if (error) { toast('人員寫入失敗：' + error.message, 'error'); return false }
    }

    toast(isEdit ? '門店已更新' : '門店已新增', 'success')
    loadTab('stores')
  }, () => {
    renderMgrList('mgr-list', pendingMembers, () => renderMgrList('mgr-list', pendingMembers))
    document.getElementById('btn-add-mgr').addEventListener('click', () => {
      const email = document.getElementById('new-mgr-email').value.trim()
      if (!email) { toast('請填入信箱', 'error'); return }
      if (pendingMembers.some(m => (m.email ?? m.manager_email) === email)) { toast('此信箱已存在', 'error'); return }
      pendingMembers.push({
        name: document.getElementById('new-mgr-name').value.trim(),
        email,
      })
      document.getElementById('new-mgr-name').value = ''
      document.getElementById('new-mgr-email').value = ''
      renderMgrList('mgr-list', pendingMembers, () => renderMgrList('mgr-list', pendingMembers))
    })
  })
}

// ── Areas ──
async function areas(content) {
  const { data: rows, error } = await supabase.from('areas').select(`
    id, area_name,
    area_members(id, name, email)
  `).order('id')

  if (error) { content.innerHTML = errHtml(error); return }

  content.innerHTML = `
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-area">＋ 新增區域</button>
    </div>
    <div class="table-wrap"><div class="table-scroll"><table>
      <thead><tr><th>區域名稱</th><th>區域主管</th><th>操作</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${esc(r.area_name)}</td>
        <td>${(r.area_members ?? []).map(m =>
          `<div style="font-size:12px">${esc(m.name)} <span style="color:var(--gray-600)">${esc(m.email)}</span></div>`
        ).join('') || '—'}</td>
        <td><button class="btn btn-secondary btn-sm btn-edit-area" data-id="${r.id}">編輯</button></td>
      </tr>`).join('')}</tbody>
    </table></div></div>
  `

  document.getElementById('btn-add-area').addEventListener('click', () => areaModal(null))
  content.querySelectorAll('.btn-edit-area').forEach(btn =>
    btn.addEventListener('click', () =>
      areaModal(rows.find(r => r.id == btn.dataset.id))))
}

function areaModal(row) {
  const isEdit = !!row
  let pendingMembers = (row?.area_members ?? []).map(m => ({ ...m }))

  showModal(isEdit ? '編輯區域' : '新增區域', `
    <div class="form-group">
      <label class="form-label">區域名稱 *</label>
      <input class="form-input" id="m-area-name" value="${esc(row?.area_name ?? '')}" />
    </div>
    <div class="form-group">
      <label class="form-label">區域主管（可多人）</label>
      <div id="mgr-list" style="margin-bottom:8px"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input class="form-input" id="new-mgr-name" placeholder="姓名" style="flex:1;min-width:100px" />
        <input class="form-input" id="new-mgr-email" placeholder="信箱" type="email" style="flex:2;min-width:160px" />
        <button class="btn btn-secondary btn-sm" id="btn-add-mgr">新增</button>
      </div>
    </div>
  `, async () => {
    const areaName = document.getElementById('m-area-name').value.trim()
    if (!areaName) { toast('區域名稱必填', 'error'); return false }

    const payload = { area_name: areaName }

    let areaId = row?.id
    if (isEdit) {
      const { error } = await supabase.from('areas').update(payload).eq('id', areaId)
      if (error) { toast('更新失敗：' + error.message, 'error'); return false }
    } else {
      const { data, error } = await supabase.from('areas').insert(payload).select('id').single()
      if (error) { toast('新增失敗：' + error.message, 'error'); return false }
      areaId = data.id
    }

    await supabase.from('area_members').delete().eq('area_id', areaId)
    if (pendingMembers.length > 0) {
      const { error } = await supabase.from('area_members').insert(
        pendingMembers.map(m => ({ area_id: areaId, name: m.name || '', email: m.email }))
      )
      if (error) { toast('主管寫入失敗：' + error.message, 'error'); return false }
    }

    toast(isEdit ? '區域已更新' : '區域已新增', 'success')
    loadTab('areas')
  }, () => {
    renderMgrList('mgr-list', pendingMembers, () => renderMgrList('mgr-list', pendingMembers))
    document.getElementById('btn-add-mgr').addEventListener('click', () => {
      const email = document.getElementById('new-mgr-email').value.trim()
      if (!email) { toast('請填入信箱', 'error'); return }
      pendingMembers.push({ name: document.getElementById('new-mgr-name').value.trim(), email })
      document.getElementById('new-mgr-name').value = ''
      document.getElementById('new-mgr-email').value = ''
      renderMgrList('mgr-list', pendingMembers, () => renderMgrList('mgr-list', pendingMembers))
    })
  })
}

// ── Business Groups ──
async function business(content) {
  const { data: rows, error } = await supabase.from('business_groups').select(`
    id, business_group_name,
    business_group_members(id, name, email)
  `).order('id')

  if (error) { content.innerHTML = errHtml(error); return }

  content.innerHTML = `
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-bg">＋ 新增事業群</button>
    </div>
    <div class="table-wrap"><div class="table-scroll"><table>
      <thead><tr><th>事業群名稱</th><th>事業群主管</th><th>操作</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${esc(r.business_group_name)}</td>
        <td>${(r.business_group_members ?? []).map(m =>
          `<div style="font-size:12px">${esc(m.name)} <span style="color:var(--gray-600)">${esc(m.email)}</span></div>`
        ).join('') || '—'}</td>
        <td><button class="btn btn-secondary btn-sm btn-edit-bg" data-id="${r.id}">編輯</button></td>
      </tr>`).join('')}</tbody>
    </table></div></div>
  `

  document.getElementById('btn-add-bg').addEventListener('click', () => bgModal(null))
  content.querySelectorAll('.btn-edit-bg').forEach(btn =>
    btn.addEventListener('click', () => bgModal(rows.find(r => r.id == btn.dataset.id))))
}

function bgModal(row) {
  const isEdit = !!row
  let pendingMembers = (row?.business_group_members ?? []).map(m => ({ ...m }))

  showModal(isEdit ? '編輯事業群' : '新增事業群', `
    <div class="form-group">
      <label class="form-label">事業群名稱 *</label>
      <input class="form-input" id="m-bg-name" value="${esc(row?.business_group_name ?? '')}" />
    </div>
    <div class="form-group">
      <label class="form-label">事業群主管（可多人）</label>
      <div id="mgr-list" style="margin-bottom:8px"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input class="form-input" id="new-mgr-name" placeholder="姓名" style="flex:1;min-width:100px" />
        <input class="form-input" id="new-mgr-email" placeholder="信箱" type="email" style="flex:2;min-width:160px" />
        <button class="btn btn-secondary btn-sm" id="btn-add-mgr">新增</button>
      </div>
    </div>
  `, async () => {
    const bgName = document.getElementById('m-bg-name').value.trim()
    if (!bgName) { toast('事業群名稱必填', 'error'); return false }

    let bgId = row?.id
    if (isEdit) {
      const { error } = await supabase.from('business_groups').update({ business_group_name: bgName }).eq('id', bgId)
      if (error) { toast('更新失敗：' + error.message, 'error'); return false }
    } else {
      const { data, error } = await supabase.from('business_groups').insert({ business_group_name: bgName }).select('id').single()
      if (error) { toast('新增失敗：' + error.message, 'error'); return false }
      bgId = data.id
    }

    await supabase.from('business_group_members').delete().eq('business_group_id', bgId)
    if (pendingMembers.length > 0) {
      const { error } = await supabase.from('business_group_members').insert(
        pendingMembers.map(m => ({ business_group_id: bgId, name: m.name || '', email: m.email }))
      )
      if (error) { toast('主管寫入失敗：' + error.message, 'error'); return false }
    }

    toast(isEdit ? '事業群已更新' : '事業群已新增', 'success')
    loadTab('business')
  }, () => {
    renderMgrList('mgr-list', pendingMembers, () => renderMgrList('mgr-list', pendingMembers))
    document.getElementById('btn-add-mgr').addEventListener('click', () => {
      const email = document.getElementById('new-mgr-email').value.trim()
      if (!email) { toast('請填入信箱', 'error'); return }
      pendingMembers.push({ name: document.getElementById('new-mgr-name').value.trim(), email })
      document.getElementById('new-mgr-name').value = ''
      document.getElementById('new-mgr-email').value = ''
      renderMgrList('mgr-list', pendingMembers, () => renderMgrList('mgr-list', pendingMembers))
    })
  })
}

// ── Google Groups ──
async function groups(content) {
  const { data: rows, error } = await supabase.from('google_group').select('*').order('id')
  if (error) { content.innerHTML = errHtml(error); return }

  content.innerHTML = `
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-group">＋ 新增品牌</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>ID</th><th>品牌名稱</th><th>建立時間</th><th>操作</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${r.id}</td><td>${esc(r.group_name)}</td><td>${fmtDate(r.created_at)}</td>
        <td><button class="btn btn-secondary btn-sm btn-edit-group" data-id="${r.id}">編輯</button></td>
      </tr>`).join('')}</tbody>
    </table></div>
  `

  document.getElementById('btn-add-group').addEventListener('click', () => groupModal(null))
  content.querySelectorAll('.btn-edit-group').forEach(btn =>
    btn.addEventListener('click', () => groupModal(rows.find(r => r.id == btn.dataset.id))))
}

function groupModal(row) {
  const isEdit = !!row
  showModal(isEdit ? '編輯品牌' : '新增品牌', `
    <div class="form-group">
      <label class="form-label">品牌名稱 *</label>
      <input class="form-input" id="m-group-name" value="${esc(row?.group_name ?? '')}" />
    </div>
  `, async () => {
    const name = document.getElementById('m-group-name').value.trim()
    if (!name) { toast('品牌名稱必填', 'error'); return false }
    const { error } = isEdit
      ? await supabase.from('google_group').update({ group_name: name }).eq('id', row.id)
      : await supabase.from('google_group').insert({ group_name: name })
    if (error) { toast('儲存失敗：' + error.message, 'error'); return false }
    toast(isEdit ? '品牌已更新' : '品牌已新增', 'success')
    loadTab('groups')
  })
}

// ── Users ──
async function users(content) {
  const { data: rows, error } = await supabase.from('user_roles').select('*').order('id')
  if (error) { content.innerHTML = errHtml(error); return }

  const ALL_ROLES = ['store', 'area_manager', 'group_manager', 'headquarters', 'super_admin']
  const ROLE_LABELS = {
    store: '門店人員', area_manager: '區域主管', group_manager: '事業群主管',
    headquarters: '總部', super_admin: '最高管理員',
  }

  content.innerHTML = `
    <div class="info-block highlight" style="margin-bottom:12px;font-size:13px">
      💡 所有登入帳號的角色都在此管理。帳號對應到門店/區域/事業群，請到各自管理頁新增人員信箱。
    </div>
    <div style="display:flex;justify-content:flex-end;margin-bottom:12px">
      <button class="btn btn-primary" id="btn-add-user">＋ 新增帳號</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>信箱</th><th>角色</th><th>Google 回覆</th><th>建立時間</th><th>操作</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${esc(r.email)}</td>
        <td><span class="badge" style="background:var(--gray-100);color:var(--gray-800)">${ROLE_LABELS[r.role] ?? r.role}</span></td>
        <td>${r.can_reply
          ? '<span class="badge badge-replied">✓ 開啟</span>'
          : '<span class="badge badge-closed">✗ 關閉</span>'}</td>
        <td>${fmtDate(r.created_at)}</td>
        <td>
          <button class="btn btn-secondary btn-sm btn-edit-user" data-id="${r.id}">編輯</button>
          <button class="btn btn-danger btn-sm btn-del-user" data-id="${r.id}" style="margin-left:4px">刪除</button>
        </td>
      </tr>`).join('')}</tbody>
    </table></div>
  `

  document.getElementById('btn-add-user').addEventListener('click', () => userModal(null, ALL_ROLES, ROLE_LABELS))
  content.querySelectorAll('.btn-edit-user').forEach(btn =>
    btn.addEventListener('click', () => userModal(rows.find(r => r.id == btn.dataset.id), ALL_ROLES, ROLE_LABELS)))
  content.querySelectorAll('.btn-del-user').forEach(btn =>
    btn.addEventListener('click', async () => {
      if (!confirm('確定要刪除此帳號？')) return
      const { error } = await supabase.from('user_roles').delete().eq('id', btn.dataset.id)
      if (error) toast('刪除失敗：' + error.message, 'error')
      else { toast('帳號已刪除', 'success'); loadTab('users') }
    }))
}

function userModal(row, allRoles, roleLabels) {
  const isEdit = !!row
  showModal(isEdit ? '編輯帳號' : '新增帳號', `
    <div class="form-group">
      <label class="form-label">信箱 *</label>
      <input class="form-input" id="m-email" type="text" value="${esc(row?.email ?? '')}" ${isEdit ? 'readonly style="background:var(--gray-50)"' : ''} />
    </div>
    <div class="form-group">
      <label class="form-label">角色 *</label>
      <select class="form-input" id="m-role">
        ${allRoles.map(r => `<option value="${r}" ${row?.role === r ? 'selected' : ''}>${roleLabels[r]}</option>`).join('')}
      </select>
    </div>
    <div class="form-group">
      <label class="form-label" style="display:flex;align-items:center;justify-content:space-between">
        <span>Google 回覆功能</span>
        <label class="toggle-switch">
          <input type="checkbox" id="m-can-reply" ${row?.can_reply ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      </label>
      <div style="font-size:12px;color:var(--gray-600);margin-top:4px">
        開啟後，該帳號可在評論詳情中送出 Google 回覆
      </div>
    </div>
  `, async () => {
    const payload = {
      email:      document.getElementById('m-email').value.trim(),
      role:       document.getElementById('m-role').value,
      can_reply:  document.getElementById('m-can-reply').checked,
      updated_at: new Date().toISOString(),
    }
    if (!payload.email) { toast('信箱必填', 'error'); return false }
    const { error } = isEdit
      ? await supabase.from('user_roles').update(payload).eq('id', row.id)
      : await supabase.from('user_roles').insert(payload)
    if (error) { toast('儲存失敗：' + error.message, 'error'); return false }
    toast(isEdit ? '帳號已更新' : '帳號已新增', 'success')
    loadTab('users')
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
      const res = await fetch('/api/import-reviews', { method: 'POST' })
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
function renderMgrList(listId, members, onChange) {
  const el = document.getElementById(listId)
  if (!el) return
  if (members.length === 0) {
    el.innerHTML = '<div style="color:var(--gray-400);font-size:13px">尚無人員</div>'
    return
  }
  el.innerHTML = members.map((m, i) => `
    <div style="display:flex;align-items:center;gap:8px;padding:6px 8px;background:var(--gray-50);border-radius:6px;margin-bottom:6px">
      <span style="font-size:13px;flex:1">${esc(m.name || m.manager_name || '')} <span style="color:var(--gray-600)">${esc(m.email || m.manager_email || '')}</span></span>
      <button class="btn btn-danger btn-sm btn-rm-mgr" data-i="${i}" style="flex-shrink:0">移除</button>
    </div>
  `).join('')

  el.querySelectorAll('.btn-rm-mgr').forEach(btn =>
    btn.addEventListener('click', () => {
      members.splice(+btn.dataset.i, 1)
      renderMgrList(listId, members, onChange)
    })
  )
}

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
