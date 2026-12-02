-- Run only against an isolated development database after migration 178.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('00000000-0000-0000-0000-000000000701', 'seat-owner@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000702', 'seat-member@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-0000-0000-000000000703', 'seat-other@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id)
VALUES ('00000000-0000-0000-0000-000000000704', 'Seat test', '00000000-0000-0000-0000-000000000701');
INSERT INTO public.account_subscriptions (account_id, seat_limit)
VALUES ('00000000-0000-0000-0000-000000000704', 2);
INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
VALUES ('00000000-0000-0000-0000-000000000701', 'Owner', 'seat-owner@example.invalid', '00000000-0000-0000-0000-000000000704', 'owner');
INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
VALUES ('00000000-0000-0000-0000-000000000702', 'Member', 'seat-member@example.invalid', '00000000-0000-0000-0000-000000000704', 'agent');
DO $$
BEGIN
  BEGIN
    INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
    VALUES ('00000000-0000-0000-0000-000000000703', 'Other', 'seat-other@example.invalid', '00000000-0000-0000-0000-000000000704', 'admin');
    RAISE EXCEPTION 'Exceeded contracted seats';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
UPDATE public.profiles SET is_active = false WHERE user_id = '00000000-0000-0000-0000-000000000702';
INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
VALUES ('00000000-0000-0000-0000-000000000703', 'Other', 'seat-other@example.invalid', '00000000-0000-0000-0000-000000000704', 'admin');
DO $$
BEGIN
  BEGIN
    UPDATE public.profiles SET is_active = true WHERE user_id = '00000000-0000-0000-0000-000000000702';
    RAISE EXCEPTION 'Reactivation exceeded contracted seats';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
ROLLBACK;
