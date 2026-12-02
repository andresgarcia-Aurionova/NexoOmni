-- Auth user creation and email delivery are separate from this transaction.
-- Only a server that has authenticated the caller may pass the actor ID.
CREATE FUNCTION public.provision_owner_member(
  p_account_id uuid,
  p_actor_user_id uuid,
  p_member_user_id uuid,
  p_full_name text,
  p_email text,
  p_role public.account_role_enum
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_owner uuid;
  v_name text;
  v_actor public.profiles%ROWTYPE;
  v_email text := lower(btrim(p_email));
BEGIN
  IF p_actor_user_id IS NULL OR p_member_user_id IS NULL
     OR p_actor_user_id = p_member_user_id OR p_full_name IS NULL
     OR char_length(btrim(p_full_name)) NOT BETWEEN 1 AND 120
     OR p_email IS NULL OR char_length(v_email) NOT BETWEEN 3 AND 320
     OR p_role IS NULL OR p_role = 'owner' THEN
    RAISE EXCEPTION 'Invalid member' USING ERRCODE = '22023';
  END IF;

  SELECT owner_user_id, name INTO v_owner, v_name
    FROM public.accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND OR v_owner IS DISTINCT FROM p_actor_user_id THEN
    RAISE EXCEPTION 'Owner required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_actor FROM public.profiles
    WHERE user_id = p_actor_user_id AND account_id = p_account_id FOR UPDATE;
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.account_role IS DISTINCT FROM 'owner'::public.account_role_enum THEN
    RAISE EXCEPTION 'Active owner required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.tenant_support_lifecycle WHERE account_id = p_account_id AND state = 'delivered'
  ) THEN
    RAISE EXCEPTION 'Account is not delivered' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM auth.users WHERE id = p_member_user_id AND lower(email) = v_email
  ) THEN
    RAISE EXCEPTION 'Auth user does not match email' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.profiles(user_id, full_name, email, account_id, account_role, is_active)
    VALUES (p_member_user_id, btrim(p_full_name), v_email, p_account_id, p_role, true);
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_name, p_actor_user_id, 'owner_member_created',
      jsonb_build_object('member_user_id', p_member_user_id, 'role', p_role));
END;
$$;
REVOKE ALL ON FUNCTION public.provision_owner_member(uuid, uuid, uuid, text, text, public.account_role_enum) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_owner_member(uuid, uuid, uuid, text, text, public.account_role_enum) TO service_role;
