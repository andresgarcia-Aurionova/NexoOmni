-- Isolated development database only. Fixtures and changes are rolled back.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-000000000971', 'identity-owner@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000972', 'identity-auth@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000973', 'identity-other@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000974', 'identity-second@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id) VALUES
  ('00000000-0000-0000-0000-000000000975', 'Identity account', '00000000-0000-0000-0000-000000000971'),
  ('00000000-0000-0000-0000-000000000976', 'Other account', '00000000-0000-0000-0000-000000000974');
INSERT INTO public.account_subscriptions (account_id, seat_limit) VALUES
  ('00000000-0000-0000-0000-000000000975', 1),
  ('00000000-0000-0000-0000-000000000976', 2);
INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role) VALUES
  ('00000000-0000-0000-0000-000000000971', 'Owner', 'identity-owner@example.invalid', '00000000-0000-0000-0000-000000000975', 'owner'),
  ('00000000-0000-0000-0000-000000000972', 'Operator', 'different-profile@example.invalid', '00000000-0000-0000-0000-000000000976', 'admin'),
  ('00000000-0000-0000-0000-000000000974', 'Other owner', 'identity-second@example.invalid', '00000000-0000-0000-0000-000000000976', 'owner');
INSERT INTO public.tenant_support_requests (account_id, operator_user_id, reason) VALUES
  ('00000000-0000-0000-0000-000000000975', '00000000-0000-0000-0000-000000000972', 'Support'),
  ('00000000-0000-0000-0000-000000000976', '00000000-0000-0000-0000-000000000973', 'Other support');
INSERT INTO public.tenant_destructive_requests (account_id, operator_user_id, action, reason)
VALUES ('00000000-0000-0000-0000-000000000975', '00000000-0000-0000-0000-000000000973', 'wipe_data', 'Wipe');

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(r, 'public.get_support_request_operators(uuid,uuid[])', 'EXECUTE') THEN
      RAISE EXCEPTION '% can access privileged identity lookup', r;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.get_support_request_operators(uuid,uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'Service role cannot access identity lookup';
  END IF;
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000971', true);
DO $$
BEGIN
  BEGIN
    PERFORM public.get_support_request_operators('00000000-0000-0000-0000-000000000975', ARRAY['00000000-0000-0000-0000-000000000972'::uuid]);
    RAISE EXCEPTION 'Authenticated caller can use privileged lookup';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE a uuid := '00000000-0000-0000-0000-000000000975';
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.get_support_request_operators(a, ARRAY['00000000-0000-0000-0000-000000000972'::uuid])
    WHERE email = 'identity-auth@example.invalid' AND full_name = 'Operator'
  ) THEN RAISE EXCEPTION 'Lookup did not use Auth email'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.get_support_request_operators(a, ARRAY['00000000-0000-0000-0000-000000000973'::uuid])
    WHERE email = 'identity-other@example.invalid' AND full_name IS NULL
  ) THEN RAISE EXCEPTION 'Destructive request operator without profile was not returned'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.get_support_request_operators(a, ARRAY['00000000-0000-0000-0000-000000000974'::uuid])
  ) THEN RAISE EXCEPTION 'Unrelated user returned'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.get_support_request_operators('00000000-0000-0000-0000-000000000976',
      ARRAY['00000000-0000-0000-0000-000000000972'::uuid])
  ) THEN RAISE EXCEPTION 'Other account received unrelated operator'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
