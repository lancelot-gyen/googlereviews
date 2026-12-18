// 評論文字工具

// 問卷「無意見」類回答，整則不列入
const NOISE_ANSWERS = /^(無|沒有|沒|無意見|沒意見|暫無|暫時沒有|目前沒有|目前無|no|na|n\/a|none|nil|好|很好|謝謝|感謝|ok|[\s.。、,，\-_~～!！?？0-9]*)$/i

export function isMeaningfulText(text) {
  const t = String(text ?? '').trim()
  return t.length > 0 && t !== '（無文字評論）' && !NOISE_ANSWERS.test(t)
}
