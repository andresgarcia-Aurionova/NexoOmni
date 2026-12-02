-- Isolated development database only. Fixtures are rolled back.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-000000000931', 'session-owner@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000932', 'session-operator@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000933', 'session-other@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id)
VALUES ('00000000-0000-0000-0000-000000000934', 'Session test', '00000000-0000-0000-0000-000000000931');
INSERT INTO public.tenant_support_lifecycle (account_id, state, updated_at)
VALUES ('00000000-0000-0000-0000-000000000934', 'delivered', now() - interval '1 hour');
INSERT INTO public.tenant_support_requests (id, account_id, operator_user_id, reason, status, decided_at, expires_at)
VALUES ('00000000-0000-0000-0000-000000000935', '00000000-0000-0000-0000-000000000934',
  '00000000-0000-0000-0000-000000000932', 'Support', 'approved', now(), now() + interval '30 minutes');
INSERT INTO public.platform_support_sessions (id, account_id, operator_user_id, operator_email, reason, created_at, expires_at, support_request_id)
VALUES ('00000000-0000-0000-0000-000000000936', '00000000-0000-0000-0000-000000000934',
  '00000000-0000-0000-0000-000000000932', 'operator@example.invalid', 'Support',
  now() - interval '30 minutes', now() + interval '1 hour', '00000000-0000-0000-0000-000000000935');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000932', true);
DO $$
BEGIN
  BEGIN
    PERFORM public.get_authorized_platform_support_session('00000000-0000-0000-0000-000000000934', '00000000-0000-0000-0000-000000000932');
    RAISE EXCEPTION 'Authenticated caller can use service-only function';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF public.is_account_member('00000000-0000-0000-0000-000000000934', 'admin') THEN
    RAISE EXCEPTION 'Summary authorization granted tenant membership';
  END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM public.get_authorized_platform_support_session('00000000-0000-0000-0000-000000000934', '00000000-0000-0000-0000-000000000932');
    RAISE EXCEPTION 'Anonymous caller can use service-only function';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-000000000934';
  op uuid := '00000000-0000-0000-0000-000000000932';
  other uuid := '00000000-0000-0000-0000-000000000933';
  req uuid := '00000000-0000-0000-0000-000000000935';
  sess uuid := '00000000-0000-0000-0000-000000000936';
BEGIN
  IF (SELECT count(*) FROM public.get_authorized_platform_support_session(a, op)) <> 1 THEN
    RAISE EXCEPTION 'Approved session rejected';
  END IF;
  IF (SELECT access_scope FROM public.tenant_support_requests WHERE id = req) <> 'summary' THEN
    RAISE EXCEPTION 'Existing-style request did not default to summary only';
  END IF;
  UPDATE public.tenant_support_requests SET access_scope = 'full' WHERE id = req;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Full-scope approval treated as a summary approval';
  END IF;
  BEGIN
    PERFORM public.create_authorized_support_session(a, op, 'operator@example.invalid', 'Support', 30);
    RAISE EXCEPTION 'Summary session opened using full-scope approval';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.tenant_support_requests SET access_scope = 'summary' WHERE id = req;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, other))
    OR EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(other, op)) THEN
    RAISE EXCEPTION 'Cross-operator or cross-account access accepted';
  END IF;
  UPDATE public.tenant_support_requests SET status = 'revoked' WHERE id = req;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Revoked authorization accepted';
  END IF;
  UPDATE public.tenant_support_requests SET status = 'approved', expires_at = now() WHERE id = req;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Expired authorization accepted';
  END IF;
  UPDATE public.tenant_support_requests SET expires_at = now() + interval '30 minutes' WHERE id = req;
  UPDATE public.tenant_support_requests SET operator_user_id = other WHERE id = req;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Another operator approval accepted';
  END IF;
  UPDATE public.tenant_support_requests SET operator_user_id = op WHERE id = req;
  UPDATE public.platform_support_sessions SET revoked_at = now() WHERE id = sess;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Closed session accepted';
  END IF;
  UPDATE public.platform_support_sessions SET revoked_at = NULL, expires_at = now() WHERE id = sess;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Expired session accepted';
  END IF;
  UPDATE public.platform_support_sessions SET expires_at = now() + interval '1 hour' WHERE id = sess;
  UPDATE public.tenant_support_lifecycle SET state = 'review' WHERE account_id = a;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Unreviewed account accepted';
  END IF;
  UPDATE public.tenant_support_lifecycle SET state = 'setup' WHERE account_id = a;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Delivered session reused in setup';
  END IF;
  UPDATE public.platform_support_sessions SET support_request_id = NULL WHERE id = sess;
  IF NOT EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Valid setup session rejected';
  END IF;
  UPDATE public.tenant_support_lifecycle SET updated_at = now() WHERE account_id = a;
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Old session survived lifecycle change';
  END IF;
END $$;
RESET ROLE;
UPDATE public.tenant_support_lifecycle SET state = 'delivered'
  WHERE account_id = '00000000-0000-0000-0000-000000000934';
UPDATE public.tenant_support_requests SET status = 'revoked'
  WHERE id = '00000000-0000-0000-0000-000000000935';
INSERT INTO public.tenant_support_requests(id, account_id, operator_user_id, reason, status, decided_at, expires_at)
VALUES ('00000000-0000-0000-0000-000000000937', '00000000-0000-0000-0000-000000000934',
  '00000000-0000-0000-0000-000000000932', 'Short approval', 'approved',
  clock_timestamp(), clock_timestamp() + interval '2 seconds');
SET LOCAL ROLE service_role;
SELECT id FROM public.create_authorized_support_session(
  '00000000-0000-0000-0000-000000000934', '00000000-0000-0000-0000-000000000932',
  'operator@example.invalid', 'Short approval', 5);
SELECT pg_sleep(2.2);
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-000000000934';
  op uuid := '00000000-0000-0000-0000-000000000932';
BEGIN
  IF EXISTS (SELECT 1 FROM public.get_authorized_platform_support_session(a, op)) THEN
    RAISE EXCEPTION 'Summary session valid after expiry in a long transaction';
  END IF;
  BEGIN
    PERFORM public.create_authorized_support_session(a, op, 'operator@example.invalid', 'Expired approval', 5);
    RAISE EXCEPTION 'Expired summary approval accepted in a long transaction';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
ROLLBACK;
