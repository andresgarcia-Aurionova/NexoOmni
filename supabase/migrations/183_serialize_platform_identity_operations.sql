-- Based on the latest definition in 181. The account row lock serializes
-- the check with other starts, delivery, and account deletion.
CREATE OR REPLACE FUNCTION public.begin_platform_identity_operation(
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
  IF EXISTS (
    SELECT 1 FROM public.platform_identity_operations WHERE account_id = p_account_id AND finished_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Identity operation already in progress or requires review' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.platform_identity_operations(account_id, actor_user_id, operation)
    VALUES (p_account_id, p_actor_user_id, p_operation) RETURNING id INTO v_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_name, p_actor_user_id, 'platform_identity_operation_started',
      jsonb_build_object('operation_id', v_id, 'operation', p_operation));
  RETURN v_id;
END;
$$;
