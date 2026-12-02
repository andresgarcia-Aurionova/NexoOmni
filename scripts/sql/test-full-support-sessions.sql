-- Isolated development database only. Fixtures and changes are rolled back.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-000000000941', 'full-owner@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000942', 'full-operator@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000943', 'full-other@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000946', 'full-agent@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000947', 'full-admin@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id)
VALUES ('00000000-0000-0000-0000-000000000944', 'Full support test', '00000000-0000-0000-0000-000000000941');
INSERT INTO public.account_subscriptions (account_id, seat_limit)
VALUES ('00000000-0000-0000-0000-000000000944', 3);
INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
VALUES
  ('00000000-0000-0000-0000-000000000941', 'Owner', 'full-owner@example.invalid', '00000000-0000-0000-0000-000000000944', 'owner'),
  ('00000000-0000-0000-0000-000000000946', 'Agent', 'full-agent@example.invalid', '00000000-0000-0000-0000-000000000944', 'agent'),
  ('00000000-0000-0000-0000-000000000947', 'Admin', 'full-admin@example.invalid', '00000000-0000-0000-0000-000000000944', 'admin');
INSERT INTO public.tenant_support_lifecycle(account_id, state)
VALUES ('00000000-0000-0000-0000-000000000944', 'setup');

DO $$
DECLARE r text; f text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH f IN ARRAY ARRAY[
      'public.create_full_support_request(uuid,uuid,text)',
      'public.open_full_support_session(uuid,uuid,uuid,text,integer)',
      'public.get_full_support_session(uuid,uuid,uuid)',
      'public.close_full_support_session(uuid,uuid,uuid)'
    ] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN
        RAISE EXCEPTION '% can execute %', r, f;
      END IF;
    END LOOP;
    IF has_table_privilege(r, 'public.platform_full_support_sessions', 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION '% has access to full support sessions', r;
    END IF;
  END LOOP;
END $$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000942', true);
DO $$
BEGIN
  BEGIN
    PERFORM public.open_full_support_session('00000000-0000-0000-0000-000000000944',
      '00000000-0000-0000-0000-000000000942', NULL, 'Setup', 60);
    RAISE EXCEPTION 'Authenticated caller can create a session';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF public.is_account_member('00000000-0000-0000-0000-000000000944', 'admin') THEN
    RAISE EXCEPTION 'Session foundation grants tenant membership';
  END IF;
END $$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-000000000944';
  op uuid := '00000000-0000-0000-0000-000000000942';
  other uuid := '00000000-0000-0000-0000-000000000943';
  s uuid;
  req uuid;
BEGIN
  BEGIN
    PERFORM public.create_full_support_request(a, op, 'Too early');
    RAISE EXCEPTION 'Request accepted before delivery';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.open_full_support_session(a, op, NULL, 'Setup', 4);
    RAISE EXCEPTION 'Session below minimum duration accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.open_full_support_session(a, op, NULL, 'Setup', 481);
    RAISE EXCEPTION 'Session above maximum duration accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  s := public.open_full_support_session(a, op, NULL, 'Initial setup', 60);
  IF NOT EXISTS (SELECT 1 FROM public.get_full_support_session(s, a, op)) THEN
    RAISE EXCEPTION 'Setup session not available';
  END IF;
  IF EXISTS (SELECT 1 FROM public.get_full_support_session(s, a, other))
    OR EXISTS (SELECT 1 FROM public.get_full_support_session(s, other, op)) THEN
    RAISE EXCEPTION 'Wrong operator or account accepted';
  END IF;
  PERFORM public.set_tenant_support_lifecycle(a, op, 'delivered');
  IF EXISTS (SELECT 1 FROM public.get_full_support_session(s, a, op)) THEN
    RAISE EXCEPTION 'Setup session survived delivery';
  END IF;
  BEGIN
    PERFORM public.open_full_support_session(a, op, NULL, 'Support', 60);
    RAISE EXCEPTION 'Unapproved session opened';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  req := public.create_full_support_request(a, op, 'Configure account');
  PERFORM set_config('test.full_request', req::text, true);
  BEGIN
    PERFORM public.open_full_support_session(a, op, req, 'Support', 60);
    RAISE EXCEPTION 'Pending request accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO public.tenant_support_requests(id, account_id, operator_user_id, reason, status, decided_at, expires_at)
    VALUES ('00000000-0000-0000-0000-000000000945', a, op, 'Summary only', 'approved', now(), now() + interval '1 hour');
  BEGIN
    PERFORM public.open_full_support_session(a, op, '00000000-0000-0000-0000-000000000945', 'Support', 60);
    RAISE EXCEPTION 'Summary approval accepted for full access';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000946', true);
DO $$
BEGIN
  BEGIN
    PERFORM public.decide_full_support_request(current_setting('test.full_request')::uuid, true, now() + interval '30 minutes');
    RAISE EXCEPTION 'Agent approved full support';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000943', true);
DO $$
BEGIN
  BEGIN
    PERFORM public.decide_full_support_request(current_setting('test.full_request')::uuid, true, now() + interval '30 minutes');
    RAISE EXCEPTION 'Other user approved full support';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000941', true);
DO $$
BEGIN
  BEGIN
    PERFORM public.decide_tenant_support_request(current_setting('test.full_request')::uuid, true, now() + interval '30 minutes');
    RAISE EXCEPTION 'Summary consent RPC approved full access';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.decide_tenant_support_request(current_setting('test.full_request')::uuid, false, NULL);
    RAISE EXCEPTION 'Summary consent RPC decided a full access request';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.decide_full_support_request('00000000-0000-0000-0000-000000000945', true, now() + interval '30 minutes');
    RAISE EXCEPTION 'Full consent RPC decided summary request';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.decide_full_support_request(current_setting('test.full_request')::uuid, true, now() - interval '1 second');
    RAISE EXCEPTION 'Expired full approval accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.decide_full_support_request(current_setting('test.full_request')::uuid, false, now() + interval '30 minutes');
    RAISE EXCEPTION 'Full rejection accepted expiration';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.decide_full_support_request(current_setting('test.full_request')::uuid, true, now() + interval '30 minutes');
  BEGIN
    PERFORM public.decide_full_support_request(current_setting('test.full_request')::uuid, true, now() + interval '1 hour');
    RAISE EXCEPTION 'Duplicate full approval accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.platform_commercial_audit
    WHERE action = 'tenant_support_approved'
      AND actor_user_id = '00000000-0000-0000-0000-000000000941'
      AND details->>'request_id' = current_setting('test.full_request')
      AND details->>'access_scope' = 'full'
  ) THEN RAISE EXCEPTION 'Full approval was not audited'; END IF;
END $$;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-000000000944';
  op uuid := '00000000-0000-0000-0000-000000000942';
  other uuid := '00000000-0000-0000-0000-000000000943';
  req uuid := current_setting('test.full_request')::uuid;
  s uuid;
  s2 uuid;
BEGIN
  BEGIN
    PERFORM public.open_full_support_session(a, other, req, 'Support', 60);
    RAISE EXCEPTION 'Another operator used approval';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  s := public.open_full_support_session(a, op, req, 'Support', 60);
  IF NOT EXISTS (SELECT 1 FROM public.get_full_support_session(s, a, op))
    OR (SELECT expires_at FROM public.platform_full_support_sessions WHERE id = s) <> now() + interval '30 minutes'
  THEN RAISE EXCEPTION 'Approved session invalid or not limited by approval'; END IF;
  UPDATE public.tenant_support_requests SET expires_at = now() WHERE id = req;
  IF EXISTS (SELECT 1 FROM public.get_full_support_session(s, a, op)) THEN
    RAISE EXCEPTION 'Expired approval accepted';
  END IF;
  BEGIN
    PERFORM public.open_full_support_session(a, op, req, 'Support', 60);
    RAISE EXCEPTION 'Expired approval opened a session';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.tenant_support_requests SET expires_at = now() + interval '30 minutes' WHERE id = req;
  UPDATE public.platform_full_support_sessions
    SET created_at = now() - interval '1 hour', expires_at = now() WHERE id = s;
  IF EXISTS (SELECT 1 FROM public.get_full_support_session(s, a, op)) THEN
    RAISE EXCEPTION 'Expired session accepted';
  END IF;
  s2 := public.open_full_support_session(a, op, req, 'Support again', 60);
  IF EXISTS (SELECT 1 FROM public.get_full_support_session(s, a, op))
    OR NOT EXISTS (SELECT 1 FROM public.get_full_support_session(s2, a, op))
  THEN RAISE EXCEPTION 'Replacement session did not invalidate earlier session'; END IF;
  BEGIN
    PERFORM public.close_full_support_session(s2, a, other);
    RAISE EXCEPTION 'Another operator closed session';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('test.full_session', s2::text, true);
END $$;
RESET ROLE;
INSERT INTO public.contacts (id, account_id, user_id, name, phone, deleted_at)
VALUES ('00000000-0000-0000-0000-000000000948', '00000000-0000-0000-0000-000000000944',
  '00000000-0000-0000-0000-000000000941', 'Archived contact', '15550000948', now());
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000942', true);
DO $$
DECLARE affected integer;
BEGIN
  DELETE FROM public.contacts WHERE id = '00000000-0000-0000-0000-000000000948';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'Active full support session allowed an unapproved direct contact deletion';
  END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = '00000000-0000-0000-0000-000000000948') THEN
    RAISE EXCEPTION 'Contact was deleted without separate owner approval';
  END IF;
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000941', true);
SELECT public.revoke_tenant_support_request(current_setting('test.full_request')::uuid);
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-000000000944';
  op uuid := '00000000-0000-0000-0000-000000000942';
  s uuid := current_setting('test.full_session')::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.get_full_support_session(s, a, op)) THEN
    RAISE EXCEPTION 'Revoked approval remains usable';
  END IF;
  PERFORM public.close_full_support_session(s, a, op);
  IF NOT EXISTS (SELECT 1 FROM public.platform_commercial_audit
    WHERE account_id = a AND actor_user_id = op AND action = 'full_support_session_closed'
      AND details->>'session_id' = s::text) THEN
    RAISE EXCEPTION 'Session close not audited';
  END IF;
  IF EXISTS (SELECT 1 FROM public.get_full_support_session(s, a, op)) THEN
    RAISE EXCEPTION 'Closed session accepted';
  END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT set_config('test.full_rejection', public.create_full_support_request(
  '00000000-0000-0000-0000-000000000944', '00000000-0000-0000-0000-000000000942',
  'Another support request')::text, true);
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000947', true);
SELECT set_config('test.expired_decision', (clock_timestamp() + interval '0.1 seconds')::text, true);
SELECT pg_sleep(0.2);
DO $$
BEGIN
  BEGIN
    PERFORM public.decide_full_support_request(current_setting('test.full_rejection')::uuid, true,
      current_setting('test.expired_decision')::timestamptz);
    RAISE EXCEPTION 'Stale transaction time accepted expired approval';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.decide_full_support_request(current_setting('test.full_rejection')::uuid, false, NULL);
END $$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.tenant_support_requests
    WHERE id = current_setting('test.full_rejection')::uuid AND status = 'rejected'
      AND decided_by = '00000000-0000-0000-0000-000000000947' AND expires_at IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM public.platform_commercial_audit
    WHERE action = 'tenant_support_rejected'
      AND actor_user_id = '00000000-0000-0000-0000-000000000947'
      AND details->>'request_id' = current_setting('test.full_rejection')
      AND details->>'access_scope' = 'full'
  ) THEN RAISE EXCEPTION 'Admin rejection was not persisted and audited'; END IF;
END $$;
INSERT INTO public.tenant_support_requests(id, account_id, operator_user_id, reason, status, decided_at, expires_at, access_scope)
VALUES ('00000000-0000-0000-0000-000000000946', '00000000-0000-0000-0000-000000000944',
  '00000000-0000-0000-0000-000000000942', 'Short approval', 'approved',
  clock_timestamp(), clock_timestamp() + interval '2 seconds', 'full');
SET LOCAL ROLE service_role;
SELECT set_config('test.short_session', public.open_full_support_session(
  '00000000-0000-0000-0000-000000000944', '00000000-0000-0000-0000-000000000942',
  '00000000-0000-0000-0000-000000000946', 'Short approval', 5)::text, true);
SELECT pg_sleep(2.2);
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-000000000944';
  op uuid := '00000000-0000-0000-0000-000000000942';
  req uuid := '00000000-0000-0000-0000-000000000946';
BEGIN
  IF EXISTS (SELECT 1 FROM public.get_full_support_session(current_setting('test.short_session')::uuid, a, op)) THEN
    RAISE EXCEPTION 'Session valid after expiry in a long transaction';
  END IF;
  BEGIN
    PERFORM public.open_full_support_session(a, op, req, 'Expired approval', 5);
    RAISE EXCEPTION 'Expired approval accepted in a long transaction';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
DELETE FROM public.accounts WHERE id = '00000000-0000-0000-0000-000000000944';
ROLLBACK;
