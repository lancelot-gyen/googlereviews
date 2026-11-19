import { supabase } from './supabase.js'

export const ROLES = {
  STORE:         'store',
  AREA_MANAGER:  'area_manager',
  GROUP_MANAGER: 'group_manager',
  HEADQUARTERS:  'headquarters',
  SUPER_ADMIN:   'super_admin',
}

export const ROLE_LABELS = {
  store:         '門店人員',
  area_manager:  '區域主管',
  group_manager: '事業群主管',
  headquarters:  '總部',
  super_admin:   '最高管理員',
}

export async function signInWithGoogle() {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin },
  })
  if (error) throw error
}

export async function signOut() {
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

export async function getSession() {
  const { data: { session } } = await supabase.auth.getSession()
  return session
}

export async function resolveRole(email) {
  // 1. 確認角色與回覆權限
  const { data: userRole } = await supabase
    .from('user_roles')
    .select('role, can_reply')
    .eq('email', email)
    .single()

  if (!userRole) return null

  const role     = userRole.role
  // super_admin 若 DB 未設定（舊資料），仍預設為 true
  const canReply = userRole.can_reply ?? (role === ROLES.SUPER_ADMIN)

  // 2. 依角色查詢對應的範圍（門店/區域/事業群）
  if (role === ROLES.STORE) {
    const { data } = await supabase
      .from('store_members')
      .select('store_id')
      .eq('email', email)
    return { role, canReply, scopeIds: data?.map(r => r.store_id) ?? [] }
  }

  if (role === ROLES.AREA_MANAGER) {
    const { data } = await supabase
      .from('area_members')
      .select('area_id')
      .eq('email', email)
    return { role, canReply, scopeIds: data?.map(r => r.area_id) ?? [] }
  }

  if (role === ROLES.GROUP_MANAGER) {
    const { data } = await supabase
      .from('business_group_members')
      .select('business_group_id')
      .eq('email', email)
    return { role, canReply, scopeIds: data?.map(r => r.business_group_id) ?? [] }
  }

  // headquarters / super_admin — 全域存取，不需 scope
  return { role, canReply, scopeIds: [] }
}

// 全域角色查評論時不以 stores 表過濾，未登記門店的評論也要看得到
export function hasGlobalAccess(roleInfo) {
  return roleInfo.role === ROLES.SUPER_ADMIN || roleInfo.role === ROLES.HEADQUARTERS
}

// 評論以 Google 門店代碼（location_id）對應門店，店名可自由修改
// 回傳 { stores: [{ code, name }], brands: [{ id, name, codes }], nameByCode }
export async function getAccessibleStores(roleInfo) {
  const { role, scopeIds } = roleInfo
  let query = supabase.from('stores').select('store_name, location_id, group_id, is_active').order('id')
  if (role === ROLES.GROUP_MANAGER)     query = query.in('business_group_id', scopeIds)
  else if (role === ROLES.AREA_MANAGER) query = query.in('area_id', scopeIds)
  else if (role === ROLES.STORE)        query = query.in('id', scopeIds)

  const [{ data: rows }, { data: brandRows }] = await Promise.all([
    query,
    supabase.from('google_group').select('id, group_name').order('id'),
  ])

  // 同一代碼可能有重複登記的門店，只取第一筆
  const byCode = new Map()
  for (const r of rows ?? []) {
    if (r.location_id && !byCode.has(r.location_id)) {
      byCode.set(r.location_id, { code: r.location_id, name: r.store_name, groupId: r.group_id, active: r.is_active !== false })
    }
  }
  // 停用的門店排在最後
  const stores = [...byCode.values()].sort((a, b) =>
    a.active !== b.active ? (a.active ? -1 : 1) : (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  const brands = (brandRows ?? [])
    .map(b => ({ id: String(b.id), name: b.group_name, codes: stores.filter(s => s.groupId === b.id).map(s => s.code) }))
    .filter(b => b.codes.length)

  return { stores, brands, nameByCode: Object.fromEntries(stores.map(s => [s.code, s.name])) }
}
