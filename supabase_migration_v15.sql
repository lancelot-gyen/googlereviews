-- v15：開啟 RLS（資料列權限），依登入者的「可見範圍」（user_scopes）限制資料存取
--
-- 規則（與網站前端 src/lib/scope.js 相同）：
--   - 未登入（anon，網頁公開金鑰）：什麼都讀不到、寫不了
--   - 最高管理員、或可見範圍含「全集團」：看得到所有評論與問卷
--   - 其他人：只看得到可見範圍內門店（含換碼前舊代碼）的評論與問卷
--   - 門店／品牌／事業群／區域等基本資料：登入者都可讀；只有最高管理員可改
--   - 帳號與可見範圍：本人可讀自己的；只有最高管理員可讀全部、可修改
--   - service_role 金鑰（n8n 若用此金鑰）不受 RLS 限制
--
-- 執行前請確認 n8n 寫入 Supabase 用的是 service_role 金鑰，否則 n8n 會寫不進評論。
BEGIN;

-- ── 1. 判斷登入者權限的函式（放在不對外開放的 schema）──
CREATE SCHEMA IF NOT EXISTS app_private;
GRANT USAGE ON SCHEMA app_private TO authenticated;

CREATE OR REPLACE FUNCTION app_private.email() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

CREATE OR REPLACE FUNCTION app_private.role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role FROM user_roles WHERE lower(email) = app_private.email() LIMIT 1
$$;

CREATE OR REPLACE FUNCTION app_private.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(app_private.role() = 'super_admin', false)
$$;

CREATE OR REPLACE FUNCTION app_private.all_access() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_private.is_admin()
      OR EXISTS (SELECT 1 FROM user_scopes WHERE lower(email) = app_private.email() AND scope_type = 'ALL')
$$;

-- 可見門店 id（任一代碼符合，就包含換碼前後整組門店）
CREATE OR REPLACE FUNCTION app_private.visible_store_ids() RETURNS SETOF int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH RECURSIVE sc AS (
    SELECT scope_type, scope_value FROM user_scopes WHERE lower(email) = app_private.email()
  ), matched AS (
    SELECT s.id
      FROM stores s
      LEFT JOIN google_group g ON g.id = s.group_id
     WHERE EXISTS (SELECT 1 FROM sc WHERE scope_type = 'ALL')
        OR s.id::text                IN (SELECT scope_value FROM sc WHERE scope_type = 'store')
        OR s.group_id::text          IN (SELECT scope_value FROM sc WHERE scope_type = 'brand')
        OR s.area_id::text           IN (SELECT scope_value FROM sc WHERE scope_type = 'area')
        OR g.business_group_id::text IN (SELECT scope_value FROM sc WHERE scope_type = 'business_group')
  ), edges AS (
    SELECT id AS a, prev_store_id AS b FROM stores WHERE prev_store_id IS NOT NULL
    UNION ALL
    SELECT prev_store_id, id FROM stores WHERE prev_store_id IS NOT NULL
  ), chain AS (
    SELECT id FROM matched
    UNION
    SELECT e.b FROM edges e JOIN chain c ON e.a = c.id
  )
  SELECT id FROM chain
$$;

CREATE OR REPLACE FUNCTION app_private.visible_codes() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT DISTINCT location_id FROM stores
   WHERE location_id IS NOT NULL AND id IN (SELECT app_private.visible_store_ids())
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM public, anon;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_private TO authenticated;

-- ── 2. 所有 public 資料表都開啟 RLS（沒有政策的表 = API 完全不可存取）──
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;

-- 重跑時先清掉本檔建立的政策
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE 'v15_%' LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
  END LOOP;
END $$;

-- ── 3. 評論 ──
CREATE POLICY v15_reviews_select ON google_reviews FOR SELECT TO authenticated
  USING ((SELECT app_private.all_access()) OR location_id IN (SELECT app_private.visible_codes()));
CREATE POLICY v15_reviews_update ON google_reviews FOR UPDATE TO authenticated
  USING ((SELECT app_private.all_access()) OR location_id IN (SELECT app_private.visible_codes()))
  WITH CHECK ((SELECT app_private.all_access()) OR location_id IN (SELECT app_private.visible_codes()));
-- 「評論匯入」（最高管理員、總部）
CREATE POLICY v15_reviews_insert ON google_reviews FOR INSERT TO authenticated
  WITH CHECK ((SELECT app_private.role()) IN ('super_admin', 'headquarters'));

-- 評論門店彙總 view 改用查詢者的權限（套用上面的 RLS）
ALTER VIEW review_locations SET (security_invoker = true);

-- ── 4. Ocard 問卷 ──
CREATE POLICY v15_ocard_select ON ocard_surveys FOR SELECT TO authenticated
  USING ((SELECT app_private.all_access())
      OR ocard_store IN (SELECT m.ocard_store FROM ocard_store_map m WHERE m.location_id IN (SELECT app_private.visible_codes())));
CREATE POLICY v15_ocard_insert ON ocard_surveys FOR INSERT TO authenticated
  WITH CHECK ((SELECT app_private.all_access()));

CREATE POLICY v15_ocard_map_select ON ocard_store_map FOR SELECT TO authenticated USING (true);
CREATE POLICY v15_ocard_map_insert ON ocard_store_map FOR INSERT TO authenticated
  WITH CHECK ((SELECT app_private.all_access()));

-- ── 5. AI 標籤快取（內容只是標籤，登入者都可讀寫）──
CREATE POLICY v15_ai_select ON ai_text_labels FOR SELECT TO authenticated USING (true);
CREATE POLICY v15_ai_insert ON ai_text_labels FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY v15_ai_update ON ai_text_labels FOR UPDATE TO authenticated USING (true) WITH CHECK (true);

-- ── 6. 基本資料：登入者可讀，最高管理員可改 ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stores', 'google_group', 'business_groups', 'areas'] LOOP
    EXECUTE format('CREATE POLICY v15_%s_select ON public.%I FOR SELECT TO authenticated USING (true)', t, t);
    EXECUTE format('CREATE POLICY v15_%s_admin ON public.%I FOR ALL TO authenticated
                      USING ((SELECT app_private.is_admin())) WITH CHECK ((SELECT app_private.is_admin()))', t, t);
  END LOOP;
END $$;

-- ── 7. 帳號與可見範圍 ──
CREATE POLICY v15_roles_select ON user_roles FOR SELECT TO authenticated
  USING (lower(email) = (SELECT app_private.email()) OR (SELECT app_private.is_admin()));
-- 公司帳號第一次登入自動註冊：只能建立自己的、門店人員、不可回覆
CREATE POLICY v15_roles_self_register ON user_roles FOR INSERT TO authenticated
  WITH CHECK (lower(email) = (SELECT app_private.email())
              AND (SELECT app_private.email()) LIKE '%@gyen.com.tw'
              AND role = 'store' AND coalesce(can_reply, false) = false);
CREATE POLICY v15_roles_admin ON user_roles FOR ALL TO authenticated
  USING ((SELECT app_private.is_admin())) WITH CHECK ((SELECT app_private.is_admin()));

CREATE POLICY v15_scopes_select ON user_scopes FOR SELECT TO authenticated
  USING (lower(email) = (SELECT app_private.email()) OR (SELECT app_private.is_admin()));
CREATE POLICY v15_scopes_admin ON user_scopes FOR ALL TO authenticated
  USING ((SELECT app_private.is_admin())) WITH CHECK ((SELECT app_private.is_admin()));

-- 舊的人員對應表（已改用 user_scopes）、備份表等：開了 RLS 但沒有政策，API 無法存取

COMMIT;

-- ── 檢查：每張表是否都開了 RLS、各有幾條政策 ──
SELECT t.tablename AS 資料表, t.rowsecurity AS 已開RLS, count(p.policyname) AS 政策數
  FROM pg_tables t LEFT JOIN pg_policies p ON p.schemaname = t.schemaname AND p.tablename = t.tablename
 WHERE t.schemaname = 'public'
 GROUP BY t.tablename, t.rowsecurity ORDER BY t.tablename;
