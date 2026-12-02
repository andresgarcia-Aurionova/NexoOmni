-- Run only against an isolated development database after migrations 175 and 176.
-- All fixtures are rolled back.
BEGIN;

INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES
  ('00000000-0000-0000-0000-000000000401', 'workflow-owner@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000402', 'workflow-operator@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000405', 'workflow-other-owner@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id)
VALUES
  ('00000000-0000-0000-0000-000000000403', 'Workflow test', '00000000-0000-0000-0000-000000000401'),
  ('00000000-0000-0000-0000-000000000404', 'Already delivered test', '00000000-0000-0000-0000-000000000405');
INSERT INTO public.account_subscriptions (account_id, seat_limit)
VALUES ('00000000-0000-0000-0000-000000000403', 1);
INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
VALUES ('00000000-0000-0000-0000-000000000401', 'Owner', 'workflow-owner@example.invalid',
        '00000000-0000-0000-0000-000000000403', 'owner');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000401', true);
DO $$
BEGIN
  BEGIN
    PERFORM public.set_tenant_support_lifecycle('00000000-0000-0000-0000-000000000403', auth.uid(), 'setup');
    RAISE EXCEPTION 'Authenticated user can set lifecycle';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.create_tenant_support_request('00000000-0000-0000-0000-000000000403', auth.uid(), 'Test request');
    RAISE EXCEPTION 'Authenticated user can create a platform request';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.create_authorized_support_session('00000000-0000-0000-0000-000000000403', auth.uid(), 'owner@example.invalid', 'Test request', 60);
    RAISE EXCEPTION 'Authenticated user can create platform support sessions';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_request_id uuid;
  v_session public.platform_support_sessions%ROWTYPE;
  v_first_session public.platform_support_sessions%ROWTYPE;
BEGIN
  BEGIN
    PERFORM public.set_tenant_support_lifecycle('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000499', 'setup');
    RAISE EXCEPTION 'Nonexistent actor accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.tenant_support_lifecycle WHERE account_id = '00000000-0000-0000-0000-000000000403')
     OR EXISTS (SELECT 1 FROM public.platform_commercial_audit WHERE account_id = '00000000-0000-0000-0000-000000000403') THEN
    RAISE EXCEPTION 'Failed transition left partial changes';
  END IF;
  BEGIN
    PERFORM public.set_tenant_support_lifecycle('00000000-0000-0000-0000-000000000499', '00000000-0000-0000-0000-000000000402', 'setup');
    RAISE EXCEPTION 'Missing account accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.set_tenant_support_lifecycle('00000000-0000-0000-0000-000000000404', '00000000-0000-0000-0000-000000000402', 'delivered');
  IF NOT EXISTS (
    SELECT 1 FROM public.platform_commercial_audit
    WHERE account_id = '00000000-0000-0000-0000-000000000404'
      AND action = 'tenant_support_lifecycle_changed'
      AND details->>'previous_state' = 'review' AND details->>'state' = 'delivered'
  ) THEN
    RAISE EXCEPTION 'Explicit review-to-delivered transition not audited';
  END IF;
  BEGIN
    PERFORM public.create_tenant_support_request('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'Test request');
    RAISE EXCEPTION 'Unreviewed account accepted a support request';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.set_tenant_support_lifecycle('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'setup');
  SELECT * INTO v_first_session FROM public.create_authorized_support_session(
    '00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'operator@example.invalid', 'Initial setup', 60);
  IF v_first_session.support_request_id IS NOT NULL THEN
    RAISE EXCEPTION 'Setup session unexpectedly bound to a request';
  END IF;
  BEGIN
    PERFORM public.create_tenant_support_request('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'Test request');
    RAISE EXCEPTION 'Setup account accepted a support request';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.set_tenant_support_lifecycle('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'delivered');
  BEGIN
    PERFORM public.create_authorized_support_session('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'operator@example.invalid', 'Test support', 60);
    RAISE EXCEPTION 'Session without approval was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.set_tenant_support_lifecycle('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'setup');
    RAISE EXCEPTION 'Delivered account returned to setup';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.create_tenant_support_request('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', '  x  ');
    RAISE EXCEPTION 'Short reason was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  v_request_id := public.create_tenant_support_request('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', '  Test request  ');
  IF NOT EXISTS (SELECT 1 FROM public.tenant_support_requests WHERE id = v_request_id AND reason = 'Test request' AND status = 'pending') THEN
    RAISE EXCEPTION 'Request not recorded';
  END IF;
  BEGIN
    PERFORM public.create_tenant_support_request('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'Another request');
    RAISE EXCEPTION 'Duplicate pending request accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  UPDATE public.tenant_support_requests
    SET status = 'approved', decided_at = now(), decided_by = '00000000-0000-0000-0000-000000000401', expires_at = now() + interval '30 minutes'
    WHERE id = v_request_id;
  SELECT * INTO v_session FROM public.create_authorized_support_session(
    '00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'operator@example.invalid', 'Test support', 60);
  IF v_session.support_request_id <> v_request_id OR v_session.expires_at <> now() + interval '30 minutes' THEN
    RAISE EXCEPTION 'Session not bound to approved request and expiry';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_support_sessions WHERE id = v_first_session.id AND revoked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Previous session was not closed when a new one started';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_commercial_audit
    WHERE action = 'support_session_started' AND details->>'session_id' = v_session.id::text) THEN
    RAISE EXCEPTION 'Session start not audited';
  END IF;
  UPDATE public.tenant_support_requests SET status = 'revoked' WHERE id = v_request_id;
  BEGIN
    PERFORM public.create_authorized_support_session('00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000402', 'operator@example.invalid', 'Test support', 60);
    RAISE EXCEPTION 'Revoked authorization allowed a session';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT count(*) FROM public.platform_commercial_audit
      WHERE account_id = '00000000-0000-0000-0000-000000000403'
        AND action = 'tenant_support_lifecycle_changed') <> 2
     OR NOT EXISTS (SELECT 1 FROM public.platform_commercial_audit
       WHERE action = 'tenant_support_requested' AND details->>'request_id' = v_request_id::text) THEN
    RAISE EXCEPTION 'Workflow audit entries missing';
  END IF;
END $$;
RESET ROLE;
ROLLBACK;
