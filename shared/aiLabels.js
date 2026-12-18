// 評論 AI 標籤：前端與 /api/ai-labels 共用的設定
// 修改提示詞（api/ai-labels.js 的 PROMPT）時請一併調高版本號，舊快取就不會再被使用
// 快取鍵＝SHA-256(品牌名稱 + 換行 + 內容)：同一句「好吃」在不同品牌會歸成不同主餐

export const AI_LABEL_VERSION = 'v2'
export const AI_LABEL_BATCH = 40          // 每次呼叫 API 最多幾則
export const AI_LABEL_MAX_CHARS = 1500    // 每則內容最多送出的字數

export const aiLabelKey = (brand, text) => `${brand ?? ''}\n${text}`
