-- v12：評論分析 — AI 標籤快取
-- 每則評論／問卷文字送 Gemini 歸納一次後存在這裡，之後同樣的文字直接讀取。
-- 只存文字的雜湊與歸納出的標籤，不存原文。

BEGIN;

CREATE TABLE IF NOT EXISTS ai_text_labels (
  text_hash       TEXT NOT NULL,              -- SHA-256(原文)
  prompt_version  TEXT NOT NULL,              -- 提示詞版本，改版後重新歸納
  pros            TEXT[] NOT NULL DEFAULT '{}',  -- 顧客肯定的點
  cons            TEXT[] NOT NULL DEFAULT '{}',  -- 顧客不滿或建議改善的點
  model           TEXT,
  created_at      TIMESTAMP DEFAULT (NOW() AT TIME ZONE 'Asia/Taipei'),
  PRIMARY KEY (text_hash, prompt_version)
);
ALTER TABLE ai_text_labels DISABLE ROW LEVEL SECURITY;

COMMIT;

SELECT COUNT(*) AS ai_text_labels_rows FROM ai_text_labels;
