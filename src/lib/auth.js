import { supabase } from './supabase.js'
import { buildScopeData, expandScopes, loadUserScopes } from './scope.js'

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

// 只接受公司網域的 Google 帳號登入與註冊
export const ALLOWED_DOMAIN = 'gyen.com.tw'
export const isAllowedEmail = email => String(email ?? '').toLowerCase().endsWith('@' + ALLOWED_DOMAIN)

export async function signInWithGoogle() {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.origin,
      // hd：Google 帳號選單只列出公司網域帳號；select_account：每次都讓使用者選帳號
      queryParams: { hd: ALLOWED_DOMAIN, prompt: 'select_account' },
    },
  })
  if (error) throw error
}

// 公司網域帳號第一次登入時自動註冊：建立帳號（門店人員、無可見範圍），等管理員勾選範圍
export async function registerUser(email) {
  const { error } = await supabase.from('user_roles').insert({ email, role: ROLES.STORE, can_reply: false })
  if (error && !/duplicate|unique/i.test(error.message)) throw error
}

export async function signOut() {
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

export async function getSession() {
  const { data: { session } } = await supabase.auth.getSession()
  return session
}

// 回傳 { role, canReply, scopes: [{ type, value }], all }
// 角色只決定功能（管理頁、首頁），可見門店完全由 user_scopes 決定；最高管理員一律全集團
export async function resolveRole(email) {
  const { data: userRole } = await supabase
    .from('user_roles')
    .select('role, can_reply')
    .eq('email', email)
    .single()

  if (!userRole) return null

  const role     = userRole.role
  // super_admin 若 DB 未設定（舊資料），仍預設為 true
  const canReply = userRole.can_reply ?? (role === ROLES.SUPER_ADMIN)

  let scopes
  try {
    scopes = await loadUserScopes(email)
  } catch {
    // 尚未執行 supabase_migration_v13.sql：總部與最高管理員維持全集團，其他人暫時看不到資料
    scopes = (role === ROLES.SUPER_ADMIN || role === ROLES.HEADQUARTERS) ? [{ type: 'ALL', value: null }] : []
  }
  const all = role === ROLES.SUPER_ADMIN || scopes.some(s => s.type === 'ALL')
  return { role, canReply, scopes, all }
}

// 全域角色查評論時不以 stores 表過濾，未登記門店的評論也要看得到
export function hasGlobalAccess(roleInfo) {
  return !!roleInfo.all
}

// 評論以 Google 門店代碼（location_id）對應門店，店名可自由修改
// 回傳 { stores: [{ code, name }], brands: [{ id, name, codes }], nameByCode }
export async function getAccessibleStores(roleInfo) {
  const [{ data: allRows }, { data: brandRows }] = await Promise.all([
    supabase.from('stores').select('id, store_name, location_id, group_id, area_id, is_active, prev_store_id').order('id'),
    supabase.from('google_group').select('id, group_name, business_group_id').order('id'),
  ])

  let rows = allRows ?? []
  if (!roleInfo.all) {
    const data = buildScopeData([], brandRows ?? [], [], rows)
    const { storeIds } = expandScopes(roleInfo.scopes ?? [], data)
    rows = rows.filter(r => storeIds.has(r.id))
  }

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
