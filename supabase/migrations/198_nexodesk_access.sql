-- No row means disabled. Only the server-side platform operator route writes.
CREATE TABLE public.account_nexodesk_access (
  account_id uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL
);
ALTER TABLE public.account_nexodesk_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_nexodesk_access FROM anon, authenticated;
GRANT SELECT ON public.account_nexodesk_access TO authenticated;
GRANT ALL ON public.account_nexodesk_access TO service_role;
CREATE POLICY own_account_nexodesk_access ON public.account_nexodesk_access
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid() AND p.account_id = account_nexodesk_access.account_id AND p.is_active)
  );

-- Deliberately service-role-only; tenants cannot read platform audit or change access.
CREATE TABLE public.nexodesk_access_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid REFERENCES public.accounts(id) ON DELETE SET NULL,
  actor_user_id uuid NOT NULL,
  enabled boolean NOT NULL,
  version integer NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.nexodesk_access_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nexodesk_access_audit FROM anon, authenticated;
GRANT ALL ON public.nexodesk_access_audit TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.nexodesk_access_audit_id_seq TO service_role;

CREATE FUNCTION public.set_nexodesk_access(
  p_account_id uuid, p_actor_user_id uuid, p_enabled boolean, p_version integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_current integer;
  v_next integer;
BEGIN
  IF p_actor_user_id IS NULL OR p_enabled IS NULL OR p_version IS NULL OR p_version < 0 THEN
    RAISE EXCEPTION 'Invalid NexoDesk access input' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = 'P0002'; END IF;
  SELECT version INTO v_current FROM public.account_nexodesk_access WHERE account_id = p_account_id;
  IF coalesce(v_current, 0) <> p_version THEN
    RAISE EXCEPTION 'NexoDesk access changed' USING ERRCODE = '40001';
  END IF;
  v_next := coalesce(v_current, 0) + 1;
  INSERT INTO public.account_nexodesk_access(account_id, enabled, version, updated_by)
    VALUES (p_account_id, p_enabled, v_next, p_actor_user_id)
    ON CONFLICT (account_id) DO UPDATE SET enabled = EXCLUDED.enabled,
      version = EXCLUDED.version, updated_by = EXCLUDED.updated_by, updated_at = now();
  INSERT INTO public.nexodesk_access_audit(account_id, actor_user_id, enabled, version)
    VALUES (p_account_id, p_actor_user_id, p_enabled, v_next);
  RETURN jsonb_build_object('enabled', p_enabled, 'version', v_next);
END;
$$;
REVOKE ALL ON FUNCTION public.set_nexodesk_access(uuid, uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_nexodesk_access(uuid, uuid, boolean, integer) TO service_role;
