-- v13：使用者「可見範圍」改成跟 BI 一樣的勾選方式
--   1. 品牌歸屬事業群（google_group.business_group_id），門店依品牌自動歸入事業群
--   2. 門店換碼：stores.prev_store_id 指向換碼前的舊門店，可見範圍會一併包含舊代碼的評論
--   3. 新表 user_scopes：一個帳號可有多筆範圍，取聯集；ALL = 全集團；沒有任何一筆 = 什麼都看不到
--   4. 舊的門店人員／區域主管／事業群主管設定轉入 user_scopes；總部與最高管理員設為全集團
BEGIN;

-- 1. 品牌 → 事業群（與 BI 一致）
ALTER TABLE google_group ADD COLUMN IF NOT EXISTS business_group_id INT REFERENCES business_groups(id);

INSERT INTO business_groups (business_group_name)
SELECT '職人事業群' WHERE NOT EXISTS (SELECT 1 FROM business_groups WHERE business_group_name = '職人事業群');

UPDATE google_group SET business_group_id = (SELECT id FROM business_groups WHERE business_group_name = '連鎖事業群')
 WHERE id IN (1, 2, 3, 10, 11, 14);   -- 開丼、bhc、胡椒廚房、菊川、一幻、天鰻
UPDATE google_group SET business_group_id = (SELECT id FROM business_groups WHERE business_group_name = '職人事業群')
 WHERE id IN (12, 13);                -- 鳥喜、星胡同

-- 2. 換碼前的舊門店
ALTER TABLE stores ADD COLUMN IF NOT EXISTS prev_store_id INT REFERENCES stores(id);
UPDATE stores SET prev_store_id = 6  WHERE id = 64;  -- 台中三井店
UPDATE stores SET prev_store_id = 10 WHERE id = 65;  -- 台南南紡店
UPDATE stores SET prev_store_id = 7  WHERE id = 66;  -- 台北101店
UPDATE stores SET prev_store_id = 8  WHERE id = 67;  -- 中和環球店
-- 新代碼門店沿用舊門店的區域
UPDATE stores n SET area_id = o.area_id
  FROM stores o
 WHERE n.prev_store_id = o.id AND n.area_id IS NULL AND o.area_id IS NOT NULL;

-- 3. 可見範圍
CREATE TABLE IF NOT EXISTS user_scopes (
  id          SERIAL PRIMARY KEY,
  email       TEXT NOT NULL,
  scope_type  TEXT NOT NULL CHECK (scope_type IN ('ALL', 'business_group', 'brand', 'area', 'store')),
  scope_value TEXT,                     -- ALL 為 NULL；其餘存對應資料表的 id
  created_at  TIMESTAMP DEFAULT (NOW() AT TIME ZONE 'Asia/Taipei')
);
CREATE INDEX IF NOT EXISTS idx_user_scopes_email ON user_scopes (email);
ALTER TABLE user_scopes DISABLE ROW LEVEL SECURITY;

-- 4. 既有設定轉入（只在該帳號還沒有任何範圍時轉，重跑不會重複）
INSERT INTO user_scopes (email, scope_type, scope_value)
SELECT email, 'ALL', NULL FROM user_roles
 WHERE role IN ('super_admin', 'headquarters')
   AND NOT EXISTS (SELECT 1 FROM user_scopes s WHERE s.email = user_roles.email);

INSERT INTO user_scopes (email, scope_type, scope_value)
SELECT DISTINCT m.email, 'store', m.store_id::TEXT FROM store_members m
 WHERE m.email IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM user_scopes s WHERE s.email = m.email);

INSERT INTO user_scopes (email, scope_type, scope_value)
SELECT DISTINCT m.email, 'area', m.area_id::TEXT FROM area_members m
 WHERE m.email IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM user_scopes s WHERE s.email = m.email);

INSERT INTO user_scopes (email, scope_type, scope_value)
SELECT DISTINCT m.email, 'business_group', m.business_group_id::TEXT FROM business_group_members m
 WHERE m.email IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM user_scopes s WHERE s.email = m.email);

COMMIT;

-- 檢查
SELECT g.group_name AS 品牌, b.business_group_name AS 事業群
  FROM google_group g LEFT JOIN business_groups b ON b.id = g.business_group_id ORDER BY g.id;
SELECT r.email, r.role, COALESCE(string_agg(s.scope_type || COALESCE(':' || s.scope_value, ''), ', '), '（無）') AS 可見範圍
  FROM user_roles r LEFT JOIN user_scopes s ON s.email = r.email
 GROUP BY r.email, r.role ORDER BY r.role, r.email;
