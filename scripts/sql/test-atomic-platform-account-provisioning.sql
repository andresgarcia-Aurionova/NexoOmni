-- Isolated development database only. All fixtures roll back.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-000000000911', 'atomic-owner@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000912', 'atomic-operator@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000913', 'atomic-other@example.invalid', '{"platform_provisioned":true}');

SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.provision_platform_account('00000000-0000-0000-0000-000000000912', '00000000-0000-0000-0000-000000000911',
      'Test', 'Owner', 'atomic-owner@example.invalid', 'basic', 1, 0, NULL);
    RAISE EXCEPTION 'Authenticated caller can provision accounts';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_result jsonb;
  v_account uuid;
  v_operation uuid;
  v_actor uuid := '00000000-0000-0000-0000-000000000912';
  v_owner uuid := '00000000-0000-0000-0000-000000000911';
BEGIN
  BEGIN
    PERFORM public.provision_platform_account(v_actor, v_owner, 'Test', 'Owner', 'wrong@example.invalid', 'basic', 1, 0, NULL);
    RAISE EXCEPTION 'Mismatched email accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.accounts WHERE owner_user_id = v_owner) THEN
    RAISE EXCEPTION 'Failed provisioning left an account';
  END IF;
  v_result := public.provision_platform_account(v_actor, v_owner, 'Test', 'Owner', 'atomic-owner@example.invalid', 'basic', 1, 0, NULL);
  v_account := (v_result->>'account_id')::uuid;
  v_operation := (v_result->>'operation_id')::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = v_owner AND account_id = v_account AND account_role = 'owner')
     OR NOT EXISTS (SELECT 1 FROM public.account_subscriptions WHERE account_id = v_account AND seat_limit = 1)
     OR NOT EXISTS (SELECT 1 FROM public.platform_identity_operations WHERE id = v_operation AND finished_at IS NULL)
  THEN RAISE EXCEPTION 'Atomic provisioning incomplete'; END IF;
  BEGIN
    PERFORM public.set_tenant_support_lifecycle(v_account, v_actor, 'delivered');
    RAISE EXCEPTION 'Delivery accepted before invitation completed';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  PERFORM public.set_tenant_support_lifecycle(v_account, v_actor, 'setup');
  BEGIN
    PERFORM public.begin_platform_identity_operation(v_account, v_actor, 'owner_invite');
    RAISE EXCEPTION 'A second identity operation was accepted during account creation';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    PERFORM public.execute_tenant_destructive_action(v_account, v_actor, 'operator@example.invalid',
      'delete_account', NULL, NULL, NULL);
    RAISE EXCEPTION 'Account deleted with an open operation';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = v_account) THEN
    RAISE EXCEPTION 'Blocked delete removed account';
  END IF;
  PERFORM public.finish_platform_identity_operation(v_operation, v_actor);
  PERFORM public.set_tenant_support_lifecycle(v_account, v_actor, 'delivered');
  BEGIN
    PERFORM public.provision_platform_account(v_actor, v_owner, 'Duplicate', 'Owner', 'atomic-owner@example.invalid', 'basic', 1, 0, NULL);
    RAISE EXCEPTION 'Duplicate owner accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM public.accounts WHERE owner_user_id = v_owner) <> 1 THEN
    RAISE EXCEPTION 'Duplicate owner created an account';
  END IF;
END $$;
RESET ROLE;
ROLLBACK;
