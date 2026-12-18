// Vercel Serverless Function
// POST /api/reply
// Header: Authorization: Bearer <Supabase access_token>
// Body: { reviewId, replyText }
// 只有登入、開啟「Google 回覆」且看得到該則評論（RLS）的帳號才能回覆
import { requireUser, getUserRole, sbFetch } from '../shared/serverAuth.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' })
  }

  const user = await requireUser(req, res)
  if (!user) return

  const { reviewId, replyText } = req.body ?? {}

  if (!reviewId || !replyText || typeof reviewId !== 'string' || typeof replyText !== 'string') {
    return res.status(400).json({ error: '缺少必要參數：reviewId 或 replyText' })
  }
  if (replyText.length > 4000) {
    return res.status(400).json({ error: '回覆內容過長' })
  }

  const role = await getUserRole(user)
  const canReply = role && (role.can_reply ?? role.role === 'super_admin')
  if (!canReply) {
    return res.status(403).json({ error: '此帳號沒有 Google 回覆權限' })
  }

  // 以呼叫者身分查評論：不在可見範圍內的評論查不到
  const seen = await sbFetch(user, `google_reviews?select=review_id&review_id=eq.${encodeURIComponent(reviewId)}&limit=1`)
  const seenRows = seen.ok ? await seen.json() : []
  if (!seenRows.length) {
    return res.status(403).json({ error: '找不到這則評論，或不在你的可見範圍內' })
  }

  // review_id 格式：accounts/{accountId}/locations/{locationId}/reviews/{reviewId}
  const parts = reviewId.split('/')
  if (parts.length < 6) {
    return res.status(400).json({ error: 'reviewId 格式錯誤，應為 accounts/.../locations/.../reviews/...' })
  }
  const accountId  = parts[1]
  const locationId = parts[3]
  const reviewPart = parts[5]

  // Step 1：用 refresh_token 換取 access_token
  let accessToken
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id:     process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
        grant_type:    'refresh_token',
      }),
    })
    const tokenData = await tokenRes.json()
    if (!tokenData.access_token) {
      return res.status(500).json({ error: '取得 access_token 失敗', detail: tokenData })
    }
    accessToken = tokenData.access_token
  } catch (err) {
    return res.status(500).json({ error: '換取 token 時發生錯誤', detail: err.message })
  }

  // Step 2：呼叫 Google My Business Reviews API
  const apiUrl = `https://mybusiness.googleapis.com/v4/accounts/${accountId}/locations/${locationId}/reviews/${reviewPart}/reply`

  try {
    const replyRes = await fetch(apiUrl, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type':  'application/json',
      },
      body: JSON.stringify({ comment: replyText }),
    })

    if (!replyRes.ok) {
      let errData = {}
      try { errData = await replyRes.json() } catch {}
      return res.status(replyRes.status).json({
        error: `Google API 回傳錯誤（${replyRes.status}）`,
        detail: errData,
      })
    }

    return res.status(200).json({ success: true })
  } catch (err) {
    return res.status(500).json({ error: '呼叫 Google API 時發生錯誤', detail: err.message })
  }
}
