-- Run only against an isolated development database after migration 194.
BEGIN;
INSERT INTO auth.users(id, email, raw_user_meta_data) VALUES
  ('00000000-0000-4000-8000-000000000801', 'desk-a@example.invalid', '{"platform_provisioned":true}'),
  ('00000000-0000-4000-8000-000000000802', 'desk-b@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts(id, name, owner_user_id) VALUES
  ('00000000-0000-4000-8000-000000000811', 'Desk A', '00000000-0000-4000-8000-000000000801'),
  ('00000000-0000-4000-8000-000000000812', 'Desk B', '00000000-0000-4000-8000-000000000802');
INSERT INTO public.profiles(user_id, account_id, account_role, full_name, email) VALUES
  ('00000000-0000-4000-8000-000000000801', '00000000-0000-4000-8000-000000000811', 'owner', 'Desk A', 'desk-a@example.invalid'),
  ('00000000-0000-4000-8000-000000000802', '00000000-0000-4000-8000-000000000812', 'owner', 'Desk B', 'desk-b@example.invalid');
DO $$
DECLARE v_result jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.account_nexodesk_access
    WHERE account_id IN ('00000000-0000-4000-8000-000000000811', '00000000-0000-4000-8000-000000000812')) THEN
    RAISE EXCEPTION 'New accounts must not be enabled';
  END IF;
  v_result := public.set_nexodesk_access('00000000-0000-4000-8000-000000000811',
    '00000000-0000-4000-8000-000000000801', true, 0);
  IF v_result <> '{"enabled":true,"version":1}'::jsonb THEN
    RAISE EXCEPTION 'Unexpected enable result';
  END IF;
  BEGIN
    PERFORM public.set_nexodesk_access('00000000-0000-4000-8000-000000000811',
      '00000000-0000-4000-8000-000000000801', false, 0);
    RAISE EXCEPTION 'Stale change was accepted';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  IF (SELECT count(*) FROM public.nexodesk_access_audit
      WHERE account_id = '00000000-0000-4000-8000-000000000811') <> 1 THEN
    RAISE EXCEPTION 'Enable and audit must be atomic, without stale-write entries';
  END IF;
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000802', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.account_nexodesk_access) THEN
    RAISE EXCEPTION 'Another account can read NexoDesk access';
  END IF;
  BEGIN
    PERFORM public.set_nexodesk_access('00000000-0000-4000-8000-000000000812',
      '00000000-0000-4000-8000-000000000802', true, 0);
    RAISE EXCEPTION 'A tenant owner enabled NexoDesk';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.account_nexodesk_access SET enabled = true;
    RAISE EXCEPTION 'A tenant can change NexoDesk access directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000801', true);
DO $$
BEGIN
  IF (SELECT count(*) FROM public.account_nexodesk_access WHERE enabled) <> 1 THEN
    RAISE EXCEPTION 'Enabled account cannot read its own access';
  END IF;
END $$;
RESET ROLE;
SELECT public.set_nexodesk_access('00000000-0000-4000-8000-000000000811',
  '00000000-0000-4000-8000-000000000801', false, 1);
DO $$
BEGIN
  IF (SELECT enabled FROM public.account_nexodesk_access
      WHERE account_id = '00000000-0000-4000-8000-000000000811') THEN
    RAISE EXCEPTION 'Disabling did not block the account';
  END IF;
  IF (SELECT count(*) FROM public.nexodesk_access_audit
      WHERE account_id = '00000000-0000-4000-8000-000000000811') <> 2 THEN
    RAISE EXCEPTION 'Disable audit missing';
  END IF;
END $$;
ROLLBACK;
