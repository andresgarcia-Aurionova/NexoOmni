-- Isolated development database only. Fixtures and changes are rolled back.
BEGIN;
INSERT INTO auth.users (id, email, raw_user_meta_data)
VALUES ('00000000-0000-0000-0000-000000000961', 'maintenance-owner@example.invalid', '{"platform_provisioned":true}');
INSERT INTO public.accounts (id, name, owner_user_id)
VALUES ('00000000-0000-0000-0000-000000000962', 'Maintenance test', '00000000-0000-0000-0000-000000000961');
INSERT INTO public.contacts (id, user_id, account_id, phone)
VALUES ('00000000-0000-0000-0000-000000000963', '00000000-0000-0000-0000-000000000961',
  '00000000-0000-0000-0000-000000000962', '5550196');

DO $$
DECLARE r text; f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.wipe_tenant_operational_data(uuid)', 'public.purge_old_messages()'] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(r, f, 'EXECUTE') THEN
        RAISE EXCEPTION '% can execute %', r, f;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'Service role cannot execute %', f;
    END IF;
  END LOOP;
END $$;

SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM public.wipe_tenant_operational_data('00000000-0000-0000-0000-000000000962');
    RAISE EXCEPTION 'Anonymous caller wiped account data';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.purge_old_messages();
    RAISE EXCEPTION 'Anonymous caller executed retention purge';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000961', true);
DO $$
BEGIN
  BEGIN
    PERFORM public.wipe_tenant_operational_data('00000000-0000-0000-0000-000000000962');
    RAISE EXCEPTION 'Authenticated caller wiped account data';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.purge_old_messages();
    RAISE EXCEPTION 'Authenticated caller executed retention purge';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = '00000000-0000-0000-0000-000000000963') THEN
    RAISE EXCEPTION 'Denied requests modified fixture';
  END IF;
END $$;

UPDATE public.platform_settings SET message_retention_days = NULL WHERE id = true;
SET LOCAL ROLE service_role;
DO $$
DECLARE v_summary jsonb; v_purge jsonb;
BEGIN
  v_summary := public.wipe_tenant_operational_data('00000000-0000-0000-0000-000000000962');
  IF (v_summary->>'contacts')::integer <> 1 THEN
    RAISE EXCEPTION 'Service role maintenance failed';
  END IF;
  v_purge := public.purge_old_messages();
  IF v_purge->>'enabled' <> 'false' OR (v_purge->>'deleted')::integer <> 0 THEN
    RAISE EXCEPTION 'Service role retention maintenance failed';
  END IF;
END $$;
RESET ROLE;
ROLLBACK;
