-- v14：只允許 @gyen.com.tw 帳號註冊（Supabase Auth「Before User Created」hook）
-- 執行後到 Supabase 後台 Authentication → Hooks → Before User Created
--   → 選 Postgres，函式選 public.hook_restrict_signup_domain → 啟用
-- 網站本身也會擋非公司帳號；這個 hook 讓 Supabase 在建立帳號前就拒絕，非公司帳號不會留在 auth.users
BEGIN;

CREATE OR REPLACE FUNCTION public.hook_restrict_signup_domain(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  email TEXT := lower(coalesce(event->'user'->>'email', ''));
BEGIN
  IF email NOT LIKE '%@gyen.com.tw' THEN
    RETURN jsonb_build_object('error', jsonb_build_object(
      'http_code', 403,
      'message', '只接受 @gyen.com.tw 公司帳號登入'));
  END IF;
  RETURN '{}'::jsonb;
END;
$$;

GRANT EXECUTE ON FUNCTION public.hook_restrict_signup_domain(jsonb) TO supabase_auth_admin;
REVOKE EXECUTE ON FUNCTION public.hook_restrict_signup_domain(jsonb) FROM authenticated, anon, public;

COMMIT;
