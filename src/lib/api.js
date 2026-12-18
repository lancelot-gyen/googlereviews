// 呼叫本站 /api/*：自動帶上登入者的 Supabase access_token（伺服器端據此驗證身分）
import { supabase } from './supabase.js'

export async function apiPost(path, body) {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  return fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}
