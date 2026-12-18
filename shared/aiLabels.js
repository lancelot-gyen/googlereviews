// 評論 AI 標籤：前端與 /api/ai-labels 共用的設定
// 修改提示詞（api/ai-labels.js 的 PROMPT）時請一併調高版本號，舊快取就不會再被使用

export const AI_LABEL_VERSION = 'v1'
export const AI_LABEL_BATCH = 40          // 每次呼叫 API 最多幾則
export const AI_LABEL_MAX_CHARS = 1500    // 每則內容最多送出的字數
