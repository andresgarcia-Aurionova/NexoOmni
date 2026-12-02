-- Auth is external to this transaction; delivery stays blocked until the
-- route has confirmed the invitation and finished the identity operation.
ALTER TABLE public.platform_identity_operations
  DROP CONSTRAINT platform_identity_operations_operation_check;
ALTER TABLE public.platform_identity_operations
  ADD CONSTRAINT platform_identity_operations_operation_check
  CHECK (operation IN ('owner_update', 'member_create', 'member_update', 'member_invite', 'owner_invite', 'account_create'));

CREATE FUNCTION public.provision_platform_account(
  p_actor_user_id uuid,
  p_owner_user_id uuid,
  p_account_name text,
  p_owner_name text,
  p_owner_email text,
  p_plan_code text,
  p_seat_limit integer,
  p_access_days integer,
  p_ends_at timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_account_id uuid;
  v_operation_id uuid;
  v_email text := lower(btrim(p_owner_email));
BEGIN
  IF p_actor_user_id IS NULL OR p_owner_user_id IS NULL
     OR p_account_name IS NULL OR char_length(btrim(p_account_name)) NOT BETWEEN 1 AND 80
     OR p_owner_name IS NULL OR char_length(btrim(p_owner_name)) NOT BETWEEN 1 AND 120
     OR p_owner_email IS NULL OR char_length(v_email) NOT BETWEEN 3 AND 320
     OR p_plan_code IS NULL OR p_plan_code NOT IN ('basic', 'ai', 'yeastar_voice', 'whatsapp_voice')
     OR p_seat_limit IS NULL OR p_seat_limit NOT BETWEEN 1 AND 1000
     OR p_access_days IS NULL OR p_access_days NOT BETWEEN 0 AND 3650
     OR (p_access_days = 0 AND p_ends_at IS NOT NULL)
     OR (p_access_days > 0 AND p_ends_at IS NULL) THEN
    RAISE EXCEPTION 'Invalid account provisioning' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM auth.users WHERE id = p_owner_user_id AND lower(email) = v_email
      AND raw_user_meta_data->>'platform_provisioned' = 'true'
  ) THEN
    RAISE EXCEPTION 'Auth user does not match' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.accounts(name, owner_user_id)
    VALUES (btrim(p_account_name), p_owner_user_id) RETURNING id INTO v_account_id;
  INSERT INTO public.account_subscriptions(account_id, plan_code, seat_limit, status, ends_at)
    VALUES (v_account_id, p_plan_code, p_seat_limit, CASE WHEN p_access_days > 0 THEN 'trial' ELSE 'active' END, p_ends_at);
  INSERT INTO public.profiles(user_id, full_name, email, account_id, account_role)
    VALUES (p_owner_user_id, btrim(p_owner_name), v_email, v_account_id, 'owner');
  INSERT INTO public.platform_identity_operations(account_id, actor_user_id, operation)
    VALUES (v_account_id, p_actor_user_id, 'account_create') RETURNING id INTO v_operation_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (v_account_id, btrim(p_account_name), p_actor_user_id, 'account_created',
      jsonb_build_object('plan_code', p_plan_code, 'seat_limit', p_seat_limit, 'access_days', p_access_days, 'ends_at', p_ends_at)),
    (v_account_id, btrim(p_account_name), p_actor_user_id, 'platform_identity_operation_started',
      jsonb_build_object('operation_id', v_operation_id, 'operation', 'account_create'));
  RETURN jsonb_build_object('account_id', v_account_id, 'operation_id', v_operation_id);
END;
$$;
REVOKE ALL ON FUNCTION public.provision_platform_account(uuid, uuid, text, text, text, text, integer, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_platform_account(uuid, uuid, text, text, text, text, integer, integer, timestamptz) TO service_role;

CREATE FUNCTION public.prevent_account_delete_with_identity_operation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.platform_identity_operations
             WHERE account_id = OLD.id AND finished_at IS NULL) THEN
    RAISE EXCEPTION 'Identity operation requires completion or investigation' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.prevent_account_delete_with_identity_operation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER prevent_account_delete_with_identity_operation
  BEFORE DELETE ON public.accounts FOR EACH ROW
  EXECUTE FUNCTION public.prevent_account_delete_with_identity_operation();
