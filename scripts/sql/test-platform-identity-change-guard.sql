-- Run only against an isolated development database. Fixtures roll back.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-000000000901', 'guard-owner@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000902', 'guard-operator@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000903', 'guard-other@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id)
VALUES ('00000000-0000-0000-0000-000000000904', 'Guard test', '00000000-0000-0000-0000-000000000901');
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.begin_platform_identity_operation('00000000-0000-0000-0000-000000000904', '00000000-0000-0000-0000-000000000902', 'owner_update');
    RAISE EXCEPTION 'Authenticated caller can bypass the platform route';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_account uuid := '00000000-0000-0000-0000-000000000904';
  v_actor uuid := '00000000-0000-0000-0000-000000000902';
  v_other uuid := '00000000-0000-0000-0000-000000000903';
  v_operation uuid;
BEGIN
  BEGIN
    PERFORM public.begin_platform_identity_operation(v_account, v_actor, 'owner_update');
    RAISE EXCEPTION 'Unreviewed account accepted an operation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM public.set_tenant_support_lifecycle(v_account, v_actor, 'setup');
  v_operation := public.begin_platform_identity_operation(v_account, v_actor, 'member_create');
  BEGIN
    PERFORM public.begin_platform_identity_operation(v_account, v_other, 'owner_update');
    RAISE EXCEPTION 'Concurrent identity operation accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    PERFORM public.set_tenant_support_lifecycle(v_account, v_actor, 'delivered');
    RAISE EXCEPTION 'Delivery accepted with an open operation';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    PERFORM public.finish_platform_identity_operation(v_operation, v_other);
    RAISE EXCEPTION 'Wrong actor finished operation';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.finish_platform_identity_operation(v_operation, v_actor);
  v_operation := public.begin_platform_identity_operation(v_account, v_actor, 'owner_invite');
  PERFORM public.finish_platform_identity_operation(v_operation, v_actor);
  BEGIN
    PERFORM public.finish_platform_identity_operation(v_operation, v_actor);
    RAISE EXCEPTION 'Operation finished twice';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.set_tenant_support_lifecycle(v_account, v_actor, 'delivered');
  BEGIN
    PERFORM public.begin_platform_identity_operation(v_account, v_actor, 'owner_update');
    RAISE EXCEPTION 'Delivered account accepted an operation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT count(*) FROM public.platform_commercial_audit
      WHERE account_id = v_account AND action IN ('platform_identity_operation_started', 'platform_identity_operation_finished')) <> 4
  THEN RAISE EXCEPTION 'Operation audit missing'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
