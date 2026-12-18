-- v15 RLS 檢查（只讀，不會改任何資料）：模擬不同身分各看得到幾筆
-- 預期：
--   未登入(anon)            → 全部 0
--   lancelot（最高管理員）  → 評論、問卷、帳號全部
--   C（指定 1 家門店）      → 只有那家門店的評論；帳號、可見範圍只看到自己的
--   gina（尚未設定範圍）    → 評論、問卷 0；帳號只看到自己 1 筆
SELECT set_config('rls_test.out', '', false);

SET ROLE anon;
SELECT set_config('rls_test.out', current_setting('rls_test.out') || concat_ws('|', '未登入(anon)',
  (SELECT count(*) FROM google_reviews), (SELECT count(*) FROM ocard_surveys), (SELECT count(*) FROM stores),
  (SELECT count(*) FROM user_roles), (SELECT count(*) FROM user_scopes)) || ';', false);
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"email":"lancelot@gyen.com.tw","role":"authenticated"}', false);
SET ROLE authenticated;
SELECT set_config('rls_test.out', current_setting('rls_test.out') || concat_ws('|', 'lancelot',
  (SELECT count(*) FROM google_reviews), (SELECT count(*) FROM ocard_surveys), (SELECT count(*) FROM stores),
  (SELECT count(*) FROM user_roles), (SELECT count(*) FROM user_scopes)) || ';', false);
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"email":"c","role":"authenticated"}', false);
SET ROLE authenticated;
SELECT set_config('rls_test.out', current_setting('rls_test.out') || concat_ws('|', 'C（指定 1 家門店）',
  (SELECT count(*) FROM google_reviews), (SELECT count(*) FROM ocard_surveys), (SELECT count(*) FROM stores),
  (SELECT count(*) FROM user_roles), (SELECT count(*) FROM user_scopes)) || ';', false);
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"email":"gina@gyen.com.tw","role":"authenticated"}', false);
SET ROLE authenticated;
SELECT set_config('rls_test.out', current_setting('rls_test.out') || concat_ws('|', 'gina（未設定範圍）',
  (SELECT count(*) FROM google_reviews), (SELECT count(*) FROM ocard_surveys), (SELECT count(*) FROM stores),
  (SELECT count(*) FROM user_roles), (SELECT count(*) FROM user_scopes)) || ';', false);
RESET ROLE;

SELECT set_config('request.jwt.claims', '', false);

SELECT split_part(x, '|', 1) AS 身分,
       split_part(x, '|', 2)::int AS 評論,
       split_part(x, '|', 3)::int AS 問卷,
       split_part(x, '|', 4)::int AS 門店,
       split_part(x, '|', 5)::int AS 帳號,
       split_part(x, '|', 6)::int AS 可見範圍
  FROM unnest(string_to_array(trim(trailing ';' FROM current_setting('rls_test.out')), ';')) AS x;
