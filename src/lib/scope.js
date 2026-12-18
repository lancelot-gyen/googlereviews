// 可見範圍（user_scopes）：與 BI「管理 → 使用者」相同的規則
//   - 一個帳號多筆範圍取聯集；有 ALL = 全集團；一筆都沒有 = 什麼都看不到
//   - 勾上層只存上層一筆（事業群／品牌），日後新開的店自動納入
//   - 「實體門店」= 換碼前後的門店串成一組（stores.prev_store_id），任一代碼符合就包含整組
import { supabase } from './supabase.js'

export const SCOPE_TYPES = ['ALL', 'business_group', 'brand', 'area', 'store']

// 讀取組樹與展開範圍所需的資料
export async function loadScopeData() {
  const [bg, br, ar, st] = await Promise.all([
    supabase.from('business_groups').select('id, business_group_name').order('id'),
    supabase.from('google_group').select('id, group_name, business_group_id').order('id'),
    supabase.from('areas').select('id, area_name').order('id'),
    supabase.from('stores').select('id, store_name, location_id, group_id, area_id, is_active, prev_store_id').order('id'),
  ])
  const err = bg.error || br.error || ar.error || st.error
  if (err) throw err
  return buildScopeData(bg.data, br.data, ar.data, st.data)
}

export function buildScopeData(businessGroups, brands, areas, stores) {
  const byId = new Map(stores.map(s => [s.id, s]))
  const replaced = new Set(stores.map(s => s.prev_store_id).filter(id => byId.has(id)))

  // 從最新的門店往回串到最舊的代碼
  const entities = []
  for (const head of stores) {
    if (replaced.has(head.id)) continue
    const chain = []
    for (let s = head, guard = 0; s && guard < 20; s = byId.get(s.prev_store_id), guard++) chain.push(s)
    entities.push({
      id: head.id,
      name: head.store_name,
      active: head.is_active !== false,
      brandId: head.group_id,
      stores: chain,
      codes: [...new Set(chain.map(s => s.location_id).filter(Boolean))],
    })
  }
  entities.sort((a, b) => a.active !== b.active ? (a.active ? -1 : 1) : a.name.localeCompare(b.name, 'zh-Hant'))

  const brandBg = new Map(brands.map(b => [b.id, b.business_group_id]))
  return { businessGroups, brands, areas, stores, entities, brandBg }
}

// scopes: [{ type, value }]（value 為字串 id；ALL 為 null）→ { all, entities, storeIds, codes }
export function expandScopes(scopes, data) {
  if (scopes.some(s => s.type === 'ALL')) {
    return { all: true, entities: data.entities, storeIds: new Set(data.stores.map(s => s.id)), codes: new Set(data.stores.map(s => s.location_id).filter(Boolean)) }
  }
  const want = type => new Set(scopes.filter(s => s.type === type).map(s => String(s.value)))
  const bgs = want('business_group'), brands = want('brand'), areas = want('area'), picked = want('store')

  const storeMatch = s =>
    picked.has(String(s.id)) ||
    brands.has(String(s.group_id)) ||
    areas.has(String(s.area_id)) ||
    (s.group_id != null && bgs.has(String(data.brandBg.get(s.group_id))))

  const entities = data.entities.filter(e => e.stores.some(storeMatch))
  const storeIds = new Set(entities.flatMap(e => e.stores.map(s => s.id)))
  const codes    = new Set(entities.flatMap(e => e.codes))
  return { all: false, entities, storeIds, codes }
}

export async function loadUserScopes(email) {
  const { data, error } = await supabase.from('user_scopes').select('scope_type, scope_value').eq('email', email)
  if (error) throw error
  return data.map(r => ({ type: r.scope_type, value: r.scope_value }))
}

// 整批替換某帳號的範圍
export async function saveUserScopes(email, scopes) {
  const { error: delErr } = await supabase.from('user_scopes').delete().eq('email', email)
  if (delErr) throw delErr
  if (!scopes.length) return
  const { error } = await supabase.from('user_scopes').insert(
    scopes.map(s => ({ email, scope_type: s.type, scope_value: s.type === 'ALL' ? null : String(s.value) })))
  if (error) throw error
}
