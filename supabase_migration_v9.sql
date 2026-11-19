-- Migration v9：門店新增停用狀態（停用的門店仍保留評論，篩選選單排到最後並標示「停用」）

BEGIN;

ALTER TABLE stores ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;

-- 已永久歇業的門店
UPDATE stores SET is_active = false WHERE id = 44; -- 開丼 燒肉vs丼飯 台中豐原Mini G店

COMMIT;

-- 執行後確認：應回傳 1 筆（id 44）
SELECT id, store_name, is_active FROM stores WHERE is_active = false;
