import './style.css'
import { supabase, assertSupabase } from './lib/supabase.js'
import { resolveRole, isAllowedEmail, registerUser, ALLOWED_DOMAIN } from './lib/auth.js'
import { DEV_MODE, getDevSession, devSignOut } from './lib/devAuth.js'
import { renderLogin, renderNoAccess } from './pages/login.js'
import { renderLayout, navigateTo } from './pages/layout.js'

async function init() {
  assertSupabase()

  let session = null

  if (DEV_MODE) {
    // ── 開發模式：從 localStorage 讀取假 session ──
    session = getDevSession()
  } else {
    // ── 正式模式：從 Supabase 讀取 Google OAuth session ──
    const { data } = await supabase.auth.getSession()
    session = data.session
  }

  // Google 或 Supabase 拒絕登入時（例如非公司網域被擋），錯誤會帶在網址上
  const urlError = readAuthError()

  if (!session) {
    renderLogin(urlError)
    return
  }

  const email = session.user.email
  const logout = () => {
    if (DEV_MODE) { devSignOut(); location.reload() }
    else supabase.auth.signOut().then(() => location.reload())
  }

  if (!DEV_MODE && !isAllowedEmail(email)) {
    await supabase.auth.signOut()
    renderLogin(`只接受 @${ALLOWED_DOMAIN} 公司帳號登入（目前選擇的是 ${email}）`)
    return
  }

  let roleInfo = await resolveRole(email)

  if (!roleInfo && !DEV_MODE) {
    try { await registerUser(email) } catch (e) { console.error('自動註冊失敗', e) }
    roleInfo = await resolveRole(email)
  }

  // 尚未開通：沒有帳號，或帳號還沒有任何可見範圍
  if (!roleInfo || (!roleInfo.all && !roleInfo.scopes?.length)) {
    renderNoAccess(email, logout, !!roleInfo)
    return
  }

  renderLayout(session.user, roleInfo)

  // 預設顯示評論列表
  const main = document.getElementById('main-content')
  const { renderReviews } = await import('./pages/reviews.js')
  renderReviews(main, session.user, roleInfo)

  // 正式模式：監聽 auth 狀態變化
  if (!DEV_MODE) {
    supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') renderLogin()
    })
  }
}

function readAuthError() {
  const params = new URLSearchParams(location.search + '&' + location.hash.replace(/^#/, ''))
  const msg = params.get('error_description') || params.get('error')
  if (!msg) return null
  history.replaceState(null, '', location.pathname)
  return decodeURIComponent(msg.replace(/\+/g, ' '))
}

init()
