-- Auth calls span multiple transactions. An unfinished operation blocks
-- delivery until its outcome has been investigated; it never expires.
-- This guard is not effective until every relevant platform route calls it.
CREATE TABLE public.platform_identity_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES auth.users(id),
  operation text NOT NULL CHECK (operation IN ('owner_update', 'member_create', 'member_update', 'member_invite', 'owner_invite')),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX platform_identity_operations_open_idx
  ON public.platform_identity_operations(account_id) WHERE finished_at IS NULL;
ALTER TABLE public.platform_identity_operations ENABLE ROW LEVEL SECURITY;
-- No client policies: only verified platform routes may use the service role.
REVOKE ALL ON public.platform_identity_operations FROM anon, authenticated;

CREATE FUNCTION public.begin_platform_identity_operation(
  p_account_id uuid, p_actor_user_id uuid, p_operation text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text; v_state text; v_id uuid;
BEGIN
  IF p_actor_user_id IS NULL OR p_operation IS NULL OR p_operation NOT IN
    ('owner_update', 'member_create', 'member_update', 'member_invite', 'owner_invite') THEN
    RAISE EXCEPTION 'Invalid operation' USING ERRCODE = '22023';
  END IF;
  SELECT name INTO v_name FROM public.accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023'; END IF;
  SELECT state INTO v_state FROM public.tenant_support_lifecycle WHERE account_id = p_account_id;
  IF v_state IS DISTINCT FROM 'setup' THEN
    RAISE EXCEPTION 'Platform identity changes require setup' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.platform_identity_operations(account_id, actor_user_id, operation)
    VALUES (p_account_id, p_actor_user_id, p_operation) RETURNING id INTO v_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_name, p_actor_user_id, 'platform_identity_operation_started',
      jsonb_build_object('operation_id', v_id, 'operation', p_operation));
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.begin_platform_identity_operation(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_platform_identity_operation(uuid, uuid, text) TO service_role;

CREATE FUNCTION public.finish_platform_identity_operation(p_operation_id uuid, p_actor_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_operation public.platform_identity_operations%ROWTYPE; v_name text;
BEGIN
  SELECT * INTO v_operation FROM public.platform_identity_operations WHERE id = p_operation_id FOR UPDATE;
  IF NOT FOUND OR v_operation.actor_user_id IS DISTINCT FROM p_actor_user_id OR v_operation.finished_at IS NOT NULL THEN
    RAISE EXCEPTION 'Operation not available' USING ERRCODE = '22023';
  END IF;
  UPDATE public.platform_identity_operations SET finished_at = now() WHERE id = p_operation_id;
  SELECT name INTO STRICT v_name FROM public.accounts WHERE id = v_operation.account_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (v_operation.account_id, v_name, p_actor_user_id, 'platform_identity_operation_finished',
      jsonb_build_object('operation_id', p_operation_id, 'operation', v_operation.operation));
END;
$$;
REVOKE ALL ON FUNCTION public.finish_platform_identity_operation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_platform_identity_operation(uuid, uuid) TO service_role;

-- This is based on the latest definition in 176.
CREATE OR REPLACE FUNCTION public.set_tenant_support_lifecycle(
  p_account_id uuid, p_operator_user_id uuid, p_state text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_account_name text; v_current_state text;
BEGIN
  IF p_operator_user_id IS NULL OR p_state IS NULL OR p_state NOT IN ('setup', 'delivered') THEN
    RAISE EXCEPTION 'Invalid lifecycle transition' USING ERRCODE = '22023';
  END IF;
  SELECT name INTO v_account_name FROM public.accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023'; END IF;
  SELECT state INTO v_current_state FROM public.tenant_support_lifecycle WHERE account_id = p_account_id;
  v_current_state := COALESCE(v_current_state, 'review');
  IF v_current_state = p_state OR v_current_state = 'delivered' THEN
    RAISE EXCEPTION 'Invalid lifecycle transition' USING ERRCODE = '22023';
  END IF;
  IF p_state = 'delivered' AND EXISTS (
    SELECT 1 FROM public.platform_identity_operations WHERE account_id = p_account_id AND finished_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Identity operation requires completion or investigation' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.tenant_support_lifecycle (account_id, state, updated_at, updated_by)
    VALUES (p_account_id, p_state, now(), p_operator_user_id)
    ON CONFLICT (account_id) DO UPDATE
      SET state = EXCLUDED.state, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_account_name, p_operator_user_id, 'tenant_support_lifecycle_changed',
      jsonb_build_object('previous_state', v_current_state, 'state', p_state));
  RETURN p_state;
END;
$$;
