-- v10：刪除重複登記的門店（id 22～42），並限制同一 Google 店家代碼只能登記一次
-- 背景：2026-04-24 重複匯入，id 22～42 與 id 1～21 的店名、location_id 完全相同，
--       但沒有區域、事業群、人員；網站只採用 id 較小的那筆，所以刪除後畫面不變。
-- 任一檢查不通過會整段取消，資料不會有任何變動。

BEGIN;

-- 1. 檢查：每一筆要刪的都必須有一筆 id 較小、代碼相同的門店，且沒有掛人員或主管
DO $$
DECLARE
  n_total   int;
  n_twin    int;
  n_members int;
  n_mgrs    int;
BEGIN
  SELECT count(*) INTO n_total FROM stores WHERE id BETWEEN 22 AND 42;
  SELECT count(*) INTO n_twin FROM stores d
   WHERE d.id BETWEEN 22 AND 42
     AND EXISTS (SELECT 1 FROM stores k WHERE k.location_id = d.location_id AND k.id < d.id);
  SELECT count(*) INTO n_members FROM store_members  WHERE store_id BETWEEN 22 AND 42;
  SELECT count(*) INTO n_mgrs    FROM store_managers WHERE store_id BETWEEN 22 AND 42;

  IF n_total <> 21 OR n_twin <> 21 THEN
    RAISE EXCEPTION '檢查失敗：id 22～42 共 % 筆，其中有重複對象的 % 筆（應皆為 21）', n_total, n_twin;
  END IF;
  IF n_members > 0 OR n_mgrs > 0 THEN
    RAISE EXCEPTION '檢查失敗：有人員(%)或主管(%)掛在要刪除的門店上', n_members, n_mgrs;
  END IF;
END $$;

-- 2. 備份要刪除的 21 筆（確認無誤後可 DROP TABLE stores_dup_backup_20261217）
CREATE TABLE stores_dup_backup_20261217 AS
  SELECT * FROM stores WHERE id BETWEEN 22 AND 42;

-- 3. 刪除
DELETE FROM stores WHERE id BETWEEN 22 AND 42;

-- 4. 之後同一個 Google 店家代碼只能登記一次
ALTER TABLE stores ADD CONSTRAINT stores_location_id_key UNIQUE (location_id);

COMMIT;

-- 5. 結果確認：門店筆數應等於代碼數（目前應為 47 / 47），備份應為 21 筆
SELECT count(*) AS 門店筆數, count(DISTINCT location_id) AS 代碼數 FROM stores;
SELECT count(*) AS 備份筆數 FROM stores_dup_backup_20261217;
