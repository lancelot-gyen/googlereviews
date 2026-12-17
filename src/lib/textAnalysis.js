// 評論關鍵字擷取：瀏覽器內建斷詞（Intl.Segmenter）＋自訂詞庫＋排除詞
// 以「出現在幾則內容」計數，避免單一長篇評論灌高某個詞

// 先整詞比對的自訂詞（避免被斷詞切碎）；長詞優先
const CUSTOM_TERMS = [
  '一本鰻', '鰻魚飯', '鰻魚', '茶泡飯', '鰻魚肝', '玉子燒', '蒲燒', '白燒', '炭火', '炭烤', '醬汁', '高湯', '山葵', '芥末',
  '胡椒飯', '胡椒廚房', '牛排', '味噌湯', '丼飯', '燒肉', '生蛋黃', '溫泉蛋', '炸雞', '韓式炸雞', '拉麵', '湯頭', '天婦羅',
  '出餐速度', '出餐', '上菜速度', '上菜', '服務態度', '服務人員', '服務生', '服務', '店員', '員工', '態度', '親切', '熱情', '貼心', '專業',
  '環境', '乾淨', '整潔', '衛生', '廁所', '洗手間', '座位', '空間', '冷氣', '吵雜', '氣氛', '裝潢',
  '價格', '價位', '太貴', '偏貴', '便宜', 'CP值', 'cp值', '份量', '分量', '飯量', '加飯', '續飯', '小菜', '白飯',
  '排隊', '等待', '等很久', '等太久', '訂位', '候位', '停車',
  '好吃', '美味', '推薦', '必吃', '回訪', '再訪', '失望', '難吃', '普通', '偏鹹', '太鹹', '偏甜', '太甜', '太油', '油膩', '燒焦', '冷掉', '軟爛', '口感', '新鮮', '有腥味', '腥味',
  '期間限定', '新品', '套餐', '定食', '甜點', '飲料',
]

// 斷詞後要排除的詞（虛詞、代名詞、無意義的回覆）
const STOP_WORDS = new Set(`
  我們 你們 他們 她們 自己 大家 這個 那個 這些 那些 這次 這裡 那裡 這樣 那樣 這家 那家 這間 一個 一些 一下 一點 一直 一樣
  可以 沒有 就是 還是 但是 不過 因為 所以 而且 已經 覺得 感覺 今天 下次 比較 有點 時候 什麼 還有 然後 如果 也是 不是 不會
  其實 只是 而已 真的 非常 很多 很好 實在 應該 可能 需要 希望 知道 看到 發現 表示 部分 整體 東西 地方 時間 之後 之前 以後 以前
  特別 每次 第一 第二 第三 一次 兩次 總是 還算 算是 不錯的 來說 對於 關於 以及 或是 或者 並且 雖然 不用 不要 不能 還要 都是
  用餐 餐廳 店家 這邊 那邊 來吃 吃到 吃了 點了 去吃 有些 有的 先生 小姐 朋友 家人 謝謝 感謝 無 沒 沒有意見 目前 暫時 沒意見
  都很 很棒 好的 更好 其他 意見 使用 繼續 保持 完全 只有 今日 是否 不知道 問題 提供 選擇 第一次 吃起來 建議 增加 加強 改善
  人員 料理 一份 每個 整個 一定 怎麼 為什麼 不好意思 還不錯 會再來 再來 下回 本次 此次 這麼 那麼 多一點 一點點
  也不 也沒 結果 超級 直接 好像 只能 根本 甚至 竟然 這種 那種 當天 剛剛 後來 最後 之類 而是 就是說 出來 起來 過來 進去 拿到 告訴
  the and for with was were are this that very good nice food
`.trim().split(/\s+/))

// 問卷「無意見」類回答，整則不列入
const NOISE_ANSWERS = /^(無|沒有|沒|無意見|沒意見|暫無|暫時沒有|目前沒有|目前無|no|na|n\/a|none|nil|好|很好|謝謝|感謝|ok|[\s.。、,，\-_~～!！?？0-9]*)$/i

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter('zh-Hant', { granularity: 'word' })
  : null

const TERMS_SORTED = [...new Set(CUSTOM_TERMS)].sort((a, b) => b.length - a.length)
const NORMALIZE = { 'cp值': 'CP值', '分量': '份量', '洗手間': '廁所' }

export function isMeaningfulText(text) {
  const t = String(text ?? '').trim()
  return t.length > 0 && t !== '（無文字評論）' && !NOISE_ANSWERS.test(t)
}

// 回傳一段文字裡出現的關鍵字（去重）
export function extractTerms(text, extraStop = new Set()) {
  let t = String(text ?? '')
  const found = new Set()

  for (const term of TERMS_SORTED) {
    if (t.includes(term)) {
      found.add(NORMALIZE[term] ?? term)
      t = t.split(term).join(' ')
    }
  }

  if (segmenter) {
    for (const seg of segmenter.segment(t)) {
      if (!seg.isWordLike) continue
      const w = seg.segment.trim()
      const isLatin = /^[a-z0-9'’-]+$/i.test(w)
      if (/^\d+$/.test(w)) continue
      if (isLatin ? w.length < 3 : w.length < 2) continue
      const key = isLatin ? w.toLowerCase() : w
      if (STOP_WORDS.has(key) || extraStop.has(key)) continue
      found.add(key)
    }
  }

  for (const s of extraStop) found.delete(s)
  return found
}

// texts: string[] → [{ word, count }]，依次數排序
export function countKeywords(texts, extraStop = new Set(), limit = 150) {
  const counts = new Map()
  for (const text of texts) {
    if (!isMeaningfulText(text)) continue
    for (const w of extractTerms(text, extraStop)) counts.set(w, (counts.get(w) ?? 0) + 1)
  }
  return [...counts.entries()]
    .filter(([, c]) => c >= 2 || counts.size < 40)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word, count]) => ({ word, count }))
}

// 由門店名稱產生排除詞（品牌、店名本身不該成為關鍵字）
export function storeNameStopWords(names) {
  const stop = new Set()
  for (const name of names) {
    if (!segmenter) break
    for (const seg of segmenter.segment(String(name))) {
      const w = seg.segment.trim()
      if (seg.isWordLike && w.length >= 2) stop.add(/^[a-z0-9]+$/i.test(w) ? w.toLowerCase() : w)
    }
  }
  // 常見品牌詞
  ;['菊川', '四代目', '開丼', 'pepper', 'lunch', 'express', '一幻', '鳥喜', '星胡同', '天鰻', 'bhc', 'chicken'].forEach(w => stop.add(w))
  // 餐點相關詞不要因為出現在店名就被排除
  ;['鰻魚', '鰻魚飯', '拉麵', '燒肉', '丼飯', '胡椒廚房', '天婦羅'].forEach(w => stop.delete(w))
  return stop
}
