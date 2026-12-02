-- Run only against an isolated development database after migration 179.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-000000000721', 'invitation-owner@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000722', 'invitation-admin@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id)
VALUES ('00000000-0000-0000-0000-000000000723', 'Invitation policy test', '00000000-0000-0000-0000-000000000721');
INSERT INTO public.account_subscriptions (account_id, seat_limit)
VALUES ('00000000-0000-0000-0000-000000000723', 2);
INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role) VALUES
  ('00000000-0000-0000-0000-000000000721', 'Owner', 'invitation-owner@example.invalid', '00000000-0000-0000-0000-000000000723', 'owner'),
  ('00000000-0000-0000-0000-000000000722', 'Admin', 'invitation-admin@example.invalid', '00000000-0000-0000-0000-000000000723', 'admin');
INSERT INTO public.account_invitations (id, account_id, token_hash, role, created_by_user_id, expires_at)
VALUES ('00000000-0000-0000-0000-000000000724', '00000000-0000-0000-0000-000000000723', 'legacy-invitation-test', 'agent',
        '00000000-0000-0000-0000-000000000721', now() + interval '1 day');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000722', true);
DO $$
DECLARE v_count integer;
BEGIN
  BEGIN
    INSERT INTO public.account_invitations (account_id, token_hash, role, expires_at)
    VALUES ('00000000-0000-0000-0000-000000000723', 'forged-admin-invite', 'admin', now() + interval '1 day');
    RAISE EXCEPTION 'Admin could create invitation directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  DELETE FROM public.account_invitations WHERE id = '00000000-0000-0000-0000-000000000724';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Admin could not revoke legacy invitation'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000721', true);
DO $$
BEGIN
  BEGIN
    INSERT INTO public.account_invitations (account_id, token_hash, role, expires_at)
    VALUES ('00000000-0000-0000-0000-000000000723', 'forged-owner-invite', 'admin', now() + interval '1 day');
    RAISE EXCEPTION 'Owner could create unverified invitation directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
ROLLBACK;
