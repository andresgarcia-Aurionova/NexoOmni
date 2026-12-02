-- Isolated development database only. Fixtures and decisions are rolled back.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-000000000501', 'delete-owner@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000502', 'delete-admin@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000503', 'delete-other@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000504', 'delete-operator@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id) VALUES
  ('00000000-0000-0000-0000-000000000511', 'Delete test', '00000000-0000-0000-0000-000000000501'),
  ('00000000-0000-0000-0000-000000000512', 'Other delete test', '00000000-0000-0000-0000-000000000503');
INSERT INTO public.account_subscriptions (account_id, seat_limit) VALUES
  ('00000000-0000-0000-0000-000000000511', 2),
  ('00000000-0000-0000-0000-000000000512', 1);
INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role) VALUES
  ('00000000-0000-0000-0000-000000000501', 'Owner', 'delete-owner@example.invalid', '00000000-0000-0000-0000-000000000511', 'owner'),
  ('00000000-0000-0000-0000-000000000502', 'Admin', 'delete-admin@example.invalid', '00000000-0000-0000-0000-000000000511', 'admin'),
  ('00000000-0000-0000-0000-000000000503', 'Other owner', 'delete-other@example.invalid', '00000000-0000-0000-0000-000000000512', 'owner');
INSERT INTO public.tenant_support_lifecycle (account_id, state) VALUES
  ('00000000-0000-0000-0000-000000000511', 'delivered');
INSERT INTO public.contacts (id, user_id, account_id, phone, deleted_at) VALUES
  ('00000000-0000-0000-0000-000000000521', '00000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-000000000511', '5550101', now()),
  ('00000000-0000-0000-0000-000000000522', '00000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-000000000511', '5550102', NULL);

SET LOCAL ROLE service_role;
DO $$
DECLARE v_request uuid;
BEGIN
  BEGIN
    PERFORM public.create_tenant_destructive_request('00000000-0000-0000-0000-000000000512', '00000000-0000-0000-0000-000000000504', 'wipe_data', NULL, 'Reset data');
    RAISE EXCEPTION 'Unreviewed account accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.create_tenant_destructive_request('00000000-0000-0000-0000-000000000511', '00000000-0000-0000-0000-000000000504', 'delete_contact', '00000000-0000-0000-0000-000000000522', 'Delete contact');
    RAISE EXCEPTION 'Unarchived contact accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  v_request := public.create_tenant_destructive_request('00000000-0000-0000-0000-000000000511', '00000000-0000-0000-0000-000000000504', 'delete_contact', '00000000-0000-0000-0000-000000000521', '  Delete contact  ');
  PERFORM set_config('test.destructive_request', v_request::text, true);
  BEGIN
    PERFORM public.create_tenant_destructive_request('00000000-0000-0000-0000-000000000511', '00000000-0000-0000-0000-000000000504', 'delete_contact', '00000000-0000-0000-0000-000000000521', 'Delete contact');
    RAISE EXCEPTION 'Duplicate pending request accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.platform_commercial_audit
    WHERE action = 'tenant_destructive_requested' AND details->>'request_id' = v_request::text) THEN
    RAISE EXCEPTION 'Request was not audited';
  END IF;
END $$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000502', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.tenant_destructive_requests) THEN RAISE EXCEPTION 'Admin can see owner requests'; END IF;
  BEGIN
    PERFORM public.decide_tenant_destructive_request(current_setting('test.destructive_request')::uuid, 'approve', now() + interval '1 hour');
    RAISE EXCEPTION 'Admin approved destructive action';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000503', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.tenant_destructive_requests) THEN RAISE EXCEPTION 'Other owner can see requests'; END IF;
  BEGIN
    PERFORM public.decide_tenant_destructive_request(current_setting('test.destructive_request')::uuid, 'approve', now() + interval '1 hour');
    RAISE EXCEPTION 'Other owner approved destructive action';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000501', true);
DO $$
DECLARE v_request uuid := current_setting('test.destructive_request')::uuid;
BEGIN
  IF (SELECT count(*) FROM public.tenant_destructive_requests) <> 1 THEN RAISE EXCEPTION 'Owner cannot see request'; END IF;
  BEGIN
    PERFORM public.create_tenant_destructive_request('00000000-0000-0000-0000-000000000511', auth.uid(), 'wipe_data', NULL, 'Reset data');
    RAISE EXCEPTION 'Owner can create platform requests';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.decide_tenant_destructive_request(v_request, 'approve', now() - interval '1 second');
    RAISE EXCEPTION 'Expired approval accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.decide_tenant_destructive_request(v_request, 'approve', now() + interval '1 hour');
  BEGIN
    PERFORM public.decide_tenant_destructive_request(v_request, 'approve', now() + interval '2 hours');
    RAISE EXCEPTION 'Duplicate approval accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.decide_tenant_destructive_request(v_request, 'revoke');
END $$;
RESET ROLE;
DO $$
BEGIN
  IF (SELECT status FROM public.tenant_destructive_requests WHERE id = current_setting('test.destructive_request')::uuid) <> 'revoked' THEN
    RAISE EXCEPTION 'Revocation was not saved';
  END IF;
  IF (SELECT count(*) FROM public.platform_commercial_audit
      WHERE details->>'request_id' = current_setting('test.destructive_request')
        AND action IN ('tenant_destructive_approve', 'tenant_destructive_revoke')) <> 2 THEN
    RAISE EXCEPTION 'Owner decisions were not audited';
  END IF;
END $$;

SET LOCAL ROLE service_role;
DO $$
DECLARE v_request uuid;
BEGIN
  BEGIN
    PERFORM public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000511',
      '00000000-0000-0000-0000-000000000504', 'operator@example.invalid', 'delete_contact',
      '00000000-0000-0000-0000-000000000521', current_setting('test.destructive_request')::uuid, NULL);
    RAISE EXCEPTION 'Revoked confirmation allowed delete';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  v_request := public.create_tenant_destructive_request('00000000-0000-0000-0000-000000000511',
    '00000000-0000-0000-0000-000000000504', 'delete_contact', '00000000-0000-0000-0000-000000000521', 'Delete contact');
  PERFORM set_config('test.approved_delete_request', v_request::text, true);
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000501', true);
RESET ROLE;
UPDATE public.contacts SET phone = '5550999' WHERE id = '00000000-0000-0000-0000-000000000521';
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.decide_tenant_destructive_request(current_setting('test.approved_delete_request')::uuid, 'approve', now() + interval '1 hour');
    RAISE EXCEPTION 'Changed contact approved';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
RESET ROLE;
UPDATE public.contacts SET phone = '5550101' WHERE id = '00000000-0000-0000-0000-000000000521';
UPDATE public.contacts SET deleted_at = now() + interval '1 second' WHERE id = '00000000-0000-0000-0000-000000000521';
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.decide_tenant_destructive_request(current_setting('test.approved_delete_request')::uuid, 'approve', now() + interval '1 hour');
    RAISE EXCEPTION 'Rearchived contact approved';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
RESET ROLE;
UPDATE public.contacts SET deleted_at = now() WHERE id = '00000000-0000-0000-0000-000000000521';
SET LOCAL TIME ZONE 'America/Mexico_City';
SET LOCAL ROLE authenticated;
SELECT public.decide_tenant_destructive_request(current_setting('test.approved_delete_request')::uuid, 'approve', now() + interval '1 hour');
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_request uuid := current_setting('test.approved_delete_request')::uuid;
  v_result jsonb;
BEGIN
  BEGIN
    PERFORM public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000511',
      '00000000-0000-0000-0000-000000000504', 'operator@example.invalid', 'wipe_data', NULL, v_request, NULL);
    RAISE EXCEPTION 'Contact approval authorized wipe';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000511',
      '00000000-0000-0000-0000-000000000503', 'other@example.invalid', 'delete_contact',
      '00000000-0000-0000-0000-000000000521', v_request, NULL);
    RAISE EXCEPTION 'Another operator used approval';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.contacts SET deleted_at = NULL WHERE id = '00000000-0000-0000-0000-000000000521';
  BEGIN
    PERFORM public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000511',
      '00000000-0000-0000-0000-000000000504', 'operator@example.invalid', 'delete_contact',
      '00000000-0000-0000-0000-000000000521', v_request, NULL);
    RAISE EXCEPTION 'Unarchived contact deleted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF (SELECT status FROM public.tenant_destructive_requests WHERE id = v_request) <> 'approved' THEN
    RAISE EXCEPTION 'Failed operation consumed the approval';
  END IF;
  UPDATE public.contacts SET deleted_at = now() WHERE id = '00000000-0000-0000-0000-000000000521';
  UPDATE public.contacts SET name = 'Changed identity' WHERE id = '00000000-0000-0000-0000-000000000521';
  BEGIN
    PERFORM public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000511',
      '00000000-0000-0000-0000-000000000504', 'operator@example.invalid', 'delete_contact',
      '00000000-0000-0000-0000-000000000521', v_request, NULL);
    RAISE EXCEPTION 'Changed contact deleted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT status FROM public.tenant_destructive_requests WHERE id = v_request) <> 'approved'
    OR NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = '00000000-0000-0000-0000-000000000521') THEN
    RAISE EXCEPTION 'Changed contact deletion did not roll back';
  END IF;
  UPDATE public.contacts SET name = NULL WHERE id = '00000000-0000-0000-0000-000000000521';
  v_result := public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000511',
    '00000000-0000-0000-0000-000000000504', 'operator@example.invalid', 'delete_contact',
    '00000000-0000-0000-0000-000000000521', v_request, 'Approved deletion');
  IF v_result->>'deleted' <> 'true'
     OR (SELECT status FROM public.tenant_destructive_requests WHERE id = v_request) <> 'consumed'
     OR NOT EXISTS (SELECT 1 FROM public.contact_audit_log WHERE snapshot->>'request_id' = v_request::text) THEN
    RAISE EXCEPTION 'Deletion was not consumed and audited';
  END IF;
  BEGIN
    PERFORM public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000511',
      '00000000-0000-0000-0000-000000000504', 'operator@example.invalid', 'delete_contact',
      '00000000-0000-0000-0000-000000000521', v_request, NULL);
    RAISE EXCEPTION 'Confirmation could be reused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$
DECLARE v_request uuid;
BEGIN
  v_request := public.create_tenant_destructive_request('00000000-0000-0000-0000-000000000511',
    '00000000-0000-0000-0000-000000000504', 'wipe_data', NULL, 'Reset test data');
  PERFORM set_config('test.wipe_request', v_request::text, true);
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000501', true);
SELECT public.decide_tenant_destructive_request(current_setting('test.wipe_request')::uuid, 'approve', now() + interval '1 hour');
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE v_result jsonb;
BEGIN
  v_result := public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000511',
    '00000000-0000-0000-0000-000000000504', 'operator@example.invalid', 'wipe_data',
    NULL, current_setting('test.wipe_request')::uuid, NULL);
  IF NOT v_result ? 'summary'
     OR (SELECT status FROM public.tenant_destructive_requests WHERE id = current_setting('test.wipe_request')::uuid) <> 'consumed'
     OR NOT EXISTS (SELECT 1 FROM public.platform_commercial_audit
       WHERE action = 'tenant_data_wiped' AND details->>'request_id' = current_setting('test.wipe_request')) THEN
    RAISE EXCEPTION 'Wipe did not consume and audit approval';
  END IF;
END $$;
RESET ROLE;
INSERT INTO public.tenant_support_lifecycle (account_id, state)
VALUES ('00000000-0000-0000-0000-000000000512', 'delivered');
SET LOCAL ROLE service_role;
DO $$
DECLARE v_request uuid;
BEGIN
  v_request := public.create_tenant_destructive_request('00000000-0000-0000-0000-000000000512',
    '00000000-0000-0000-0000-000000000504', 'delete_account', NULL, 'Delete test account');
  PERFORM set_config('test.account_request', v_request::text, true);
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000503', true);
SELECT public.decide_tenant_destructive_request(current_setting('test.account_request')::uuid, 'approve', now() + interval '1 hour');
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE v_result jsonb;
BEGIN
  v_result := public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000512',
    '00000000-0000-0000-0000-000000000504', 'operator@example.invalid', 'delete_account',
    NULL, current_setting('test.account_request')::uuid, NULL);
  IF v_result->>'owner_user_id' <> '00000000-0000-0000-0000-000000000503'
     OR EXISTS (SELECT 1 FROM public.accounts WHERE id = '00000000-0000-0000-0000-000000000512')
     OR NOT EXISTS (SELECT 1 FROM public.platform_commercial_audit
       WHERE action = 'account_deleted' AND details->>'request_id' = current_setting('test.account_request')) THEN
    RAISE EXCEPTION 'Account deletion did not preserve audit and owner identity';
  END IF;
END $$;
RESET ROLE;
INSERT INTO public.tenant_destructive_requests
  (id, account_id, operator_user_id, action, reason, status, decided_at, expires_at)
VALUES ('00000000-0000-0000-0000-000000000531', '00000000-0000-0000-0000-000000000511',
  '00000000-0000-0000-0000-000000000504', 'wipe_data', 'Short approval',
  'approved', clock_timestamp(), clock_timestamp() + interval '2 seconds');
SELECT pg_sleep(2.2);
SET LOCAL ROLE service_role;
DO $$
BEGIN
  BEGIN
    PERFORM public.execute_tenant_destructive_action('00000000-0000-0000-0000-000000000511',
      '00000000-0000-0000-0000-000000000504', 'operator@example.invalid', 'wipe_data',
      NULL, '00000000-0000-0000-0000-000000000531', NULL);
    RAISE EXCEPTION 'Expired confirmation accepted in a long transaction';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT status FROM public.tenant_destructive_requests
      WHERE id = '00000000-0000-0000-0000-000000000531') <> 'approved' THEN
    RAISE EXCEPTION 'Expired confirmation was consumed';
  END IF;
END $$;
RESET ROLE;
ROLLBACK;
