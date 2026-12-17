-- v11：評論分析 — Ocard 問卷資料表
-- 只存分析需要的欄位；手機、名稱、生日、會員卡號、會員等級、性別、最佳服務人員一律不存。
-- 意見文字中的手機、電話、email 已在瀏覽器端遮蔽為「＊＊＊」後才寫入。

BEGIN;

-- 1. Ocard 店名 ↔ Google 門店代碼（一個 Ocard 店可對應多個 Google 頁面）
CREATE TABLE IF NOT EXISTS ocard_store_map (
  ocard_store  TEXT NOT NULL,
  location_id  TEXT NOT NULL REFERENCES stores(location_id) ON UPDATE CASCADE ON DELETE CASCADE,
  created_at   TIMESTAMP DEFAULT (NOW() AT TIME ZONE 'Asia/Taipei'),
  PRIMARY KEY (ocard_store, location_id)
);
ALTER TABLE ocard_store_map DISABLE ROW LEVEL SECURITY;

-- 2. 問卷（去識別化）
CREATE TABLE IF NOT EXISTS ocard_surveys (
  id                BIGSERIAL PRIMARY KEY,
  survey_hash       TEXT NOT NULL UNIQUE,      -- 去重用：店別＋時間＋答案內容的雜湊，不含個資
  ocard_store       TEXT NOT NULL,
  completed_at      TIMESTAMP NOT NULL,        -- 完成填寫時間（台灣時間，不含時區）
  sent_at           TIMESTAMP,
  source            TEXT,                      -- 自動／掃描
  age_group         TEXT,
  visit_count       TEXT,
  visit_reason      TEXT,
  score_taste       SMALLINT CHECK (score_taste BETWEEN 1 AND 5),
  score_env         SMALLINT CHECK (score_env BETWEEN 1 AND 5),
  score_service     SMALLINT CHECK (score_service BETWEEN 1 AND 5),
  score_speed       SMALLINT CHECK (score_speed BETWEEN 1 AND 5),
  score_atmosphere  SMALLINT CHECK (score_atmosphere BETWEEN 1 AND 5),
  comment           TEXT,                      -- 其他寶貴意見與建議
  new_item_comment  TEXT,                      -- 對期間限定新品的想法
  imported_at       TIMESTAMP DEFAULT (NOW() AT TIME ZONE 'Asia/Taipei'),
  imported_by       TEXT
);
CREATE INDEX IF NOT EXISTS ocard_surveys_store_time ON ocard_surveys (ocard_store, completed_at);
ALTER TABLE ocard_surveys DISABLE ROW LEVEL SECURITY;

-- 3. 菊川 8 間店的對應（台北中山店 = 四代目菊川 台北店；大巨蛋店對應兩個 Google 頁面）
INSERT INTO ocard_store_map (ocard_store, location_id) VALUES
  ('うなぎ四代目菊かわ 新竹巨城店',               '7179156354175179539'),
  ('うなぎ四代目菊かわ SOGO天母店',               '10499959017472121011'),
  ('うなぎ四代目菊かわ 高雄漢神巨蛋店',           '4324691898167145765'),
  ('うなぎ四代目菊かわ 台中漢神洲際店',           '1526023040786345159'),
  ('うなぎ四代目菊かわ 台北中山店',               '10966395566749668260'),
  ('うなぎ四代目菊かわ 微風信義店',               '4004452366845150993'),
  ('うなぎ四代目菊かわ 遠東Garden City大巨蛋店',  '376834707421807545'),
  ('うなぎ四代目菊かわ 遠東Garden City大巨蛋店',  '17102004951229696621'),
  ('うなぎ四代目菊かわ 台中西屯店',               '3469796713302539769')
ON CONFLICT DO NOTHING;

COMMIT;

SELECT o.ocard_store, s.store_name
FROM ocard_store_map o JOIN stores s ON s.location_id = o.location_id
ORDER BY 1, 2;
