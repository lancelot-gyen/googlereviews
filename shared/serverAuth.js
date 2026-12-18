// Vercel 函式共用：驗證呼叫者的 Supabase 登入，並以「呼叫者的身分」存取資料庫（套用 RLS）
// 前端呼叫 /api/* 時要帶 Authorization: Bearer <Supabase access_token>
export const ALLOWED_DOMAIN = 'gyen.com.tw'

const sbUrl = () => process.env.VITE_SUPABASE_URL
const sbKey = () => process.env.VITE_SUPABASE_ANON_KEY

// 回傳 { email, token }；未登入、token 失效或非公司帳號回傳 null
export async function getUser(req) {
  const auth  = String(req.headers.authorization ?? '')
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!token || !sbUrl() || !sbKey()) return null
  try {
    const r = await fetch(`${sbUrl()}/auth/v1/user`, { headers: { apikey: sbKey(), Authorization: `Bearer ${token}` } })
    if (!r.ok) return null
    const u = await r.json()
    const email = String(u?.email ?? '').toLowerCase()
    if (!email.endsWith('@' + ALLOWED_DOMAIN)) return null
    return { email, token }
  } catch {
    return null
  }
}

// 以呼叫者身分呼叫 Supabase REST（path 例如 'google_reviews?select=id'）
export function sbFetch(user, path, init = {}) {
  return fetch(`${sbUrl()}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: sbKey(),
      Authorization: `Bearer ${user.token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
}

// 呼叫者在 user_roles 的資料（RLS 只讓本人讀到自己那筆）
export async function getUserRole(user) {
  const r = await sbFetch(user, `user_roles?select=role,can_reply&email=eq.${encodeURIComponent(user.email)}&limit=1`)
  if (!r.ok) return null
  const rows = await r.json()
  return rows[0] ?? null
}

// 驗證失敗時直接回應；成功回傳 user
export async function requireUser(req, res) {
  const user = await getUser(req)
  if (!user) {
    res.status(401).json({ error: '請先用公司 Google 帳號登入', code: 'UNAUTHORIZED' })
    return null
  }
  return user
}
