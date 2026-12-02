-- Only for an isolated development database. Fixtures are rolled back.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-000000000801', 'owner-provision@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000802', 'admin-provision@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000803', 'new-provision@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000804', 'other-provision@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id)
VALUES ('00000000-0000-0000-0000-000000000805', 'Provision test', '00000000-0000-0000-0000-000000000801');
INSERT INTO public.account_subscriptions (account_id, seat_limit)
VALUES ('00000000-0000-0000-0000-000000000805', 3);
INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role) VALUES
  ('00000000-0000-0000-0000-000000000801', 'Owner', 'owner-provision@example.invalid', '00000000-0000-0000-0000-000000000805', 'owner'),
  ('00000000-0000-0000-0000-000000000802', 'Admin', 'admin-provision@example.invalid', '00000000-0000-0000-0000-000000000805', 'admin');
INSERT INTO public.tenant_support_lifecycle(account_id, state)
VALUES ('00000000-0000-0000-0000-000000000805', 'delivered');

SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.provision_owner_member('00000000-0000-0000-0000-000000000805', '00000000-0000-0000-0000-000000000801',
      '00000000-0000-0000-0000-000000000803', 'New', 'new-provision@example.invalid', 'admin');
    RAISE EXCEPTION 'Authenticated caller can bypass the server';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE v_account uuid := '00000000-0000-0000-0000-000000000805';
        v_owner uuid := '00000000-0000-0000-0000-000000000801';
        v_admin uuid := '00000000-0000-0000-0000-000000000802';
        v_new uuid := '00000000-0000-0000-0000-000000000803';
        v_other uuid := '00000000-0000-0000-0000-000000000804';
BEGIN
  BEGIN
    PERFORM public.provision_owner_member(v_account, v_admin, v_new, 'New', 'new-provision@example.invalid', 'admin');
    RAISE EXCEPTION 'Admin accepted as owner';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.provision_owner_member(v_account, v_owner, v_new, 'New', 'wrong@example.invalid', 'agent');
    RAISE EXCEPTION 'Wrong email accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.provision_owner_member(v_account, v_owner, v_new, 'New', 'new-provision@example.invalid', 'owner');
    RAISE EXCEPTION 'Owner role accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  UPDATE public.profiles SET is_active = false WHERE user_id = v_owner;
  BEGIN
    PERFORM public.provision_owner_member(v_account, v_owner, v_new, 'New', 'new-provision@example.invalid', 'agent');
    RAISE EXCEPTION 'Inactive owner accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.profiles SET is_active = true WHERE user_id = v_owner;
  UPDATE public.tenant_support_lifecycle SET state = 'setup' WHERE account_id = v_account;
  BEGIN
    PERFORM public.provision_owner_member(v_account, v_owner, v_new, 'New', 'new-provision@example.invalid', 'agent');
    RAISE EXCEPTION 'Setup account accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.tenant_support_lifecycle SET state = 'delivered' WHERE account_id = v_account;
  UPDATE public.account_subscriptions SET status = 'suspended' WHERE account_id = v_account;
  BEGIN
    PERFORM public.provision_owner_member(v_account, v_owner, v_new, 'New', 'new-provision@example.invalid', 'agent');
    RAISE EXCEPTION 'Suspended account accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.account_subscriptions SET status = 'active' WHERE account_id = v_account;
  PERFORM public.provision_owner_member(v_account, v_owner, v_new, '  New  ', 'NEW-PROVISION@example.invalid', 'admin');
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = v_new AND account_id = v_account AND full_name = 'New' AND account_role = 'admin')
     OR NOT EXISTS (SELECT 1 FROM public.platform_commercial_audit WHERE account_id = v_account AND actor_user_id = v_owner AND action = 'owner_member_created' AND details->>'member_user_id' = v_new::text) THEN
    RAISE EXCEPTION 'Member or audit missing';
  END IF;
  BEGIN
    PERFORM public.provision_owner_member(v_account, v_owner, v_new, 'New', 'new-provision@example.invalid', 'agent');
    RAISE EXCEPTION 'Existing profile accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.provision_owner_member(v_account, v_owner, v_other, 'Other', 'other-provision@example.invalid', 'agent');
    RAISE EXCEPTION 'Seat limit exceeded';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE user_id = v_other) OR EXISTS (
    SELECT 1 FROM public.platform_commercial_audit WHERE details->>'member_user_id' = v_other::text
  ) THEN RAISE EXCEPTION 'Failed operation left partial data'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
