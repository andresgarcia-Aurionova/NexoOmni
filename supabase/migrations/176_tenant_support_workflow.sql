-- Foundation for the platform workflow only. These functions do not grant
-- tenant access; callers must authenticate platform operators before using
-- the service role and must enforce authorization separately on every read.

ALTER TABLE public.platform_support_sessions
  ADD COLUMN support_request_id uuid REFERENCES public.tenant_support_requests(id) ON DELETE SET NULL;

CREATE FUNCTION public.set_tenant_support_lifecycle(
  p_account_id uuid,
  p_operator_user_id uuid,
  p_state text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_account_name text;
  v_current_state text;
BEGIN
  IF p_operator_user_id IS NULL OR p_state IS NULL OR p_state NOT IN ('setup', 'delivered') THEN
    RAISE EXCEPTION 'Invalid lifecycle transition' USING ERRCODE = '22023';
  END IF;

  SELECT name INTO v_account_name FROM public.accounts
    WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023';
  END IF;

  SELECT state INTO v_current_state FROM public.tenant_support_lifecycle
    WHERE account_id = p_account_id;
  v_current_state := COALESCE(v_current_state, 'review');

  IF v_current_state = p_state OR v_current_state = 'delivered' THEN
    RAISE EXCEPTION 'Invalid lifecycle transition' USING ERRCODE = '22023';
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
REVOKE ALL ON FUNCTION public.set_tenant_support_lifecycle(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_tenant_support_lifecycle(uuid, uuid, text) TO service_role;

CREATE FUNCTION public.create_tenant_support_request(
  p_account_id uuid,
  p_operator_user_id uuid,
  p_reason text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_account_name text;
  v_state text;
  v_request_id uuid;
  v_reason text := btrim(p_reason);
BEGIN
  IF p_operator_user_id IS NULL OR v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'Invalid support request' USING ERRCODE = '22023';
  END IF;

  SELECT name INTO v_account_name FROM public.accounts
    WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023';
  END IF;
  SELECT state INTO v_state FROM public.tenant_support_lifecycle WHERE account_id = p_account_id;
  IF v_state IS DISTINCT FROM 'delivered' THEN
    RAISE EXCEPTION 'Account has not been delivered' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tenant_support_requests
      WHERE account_id = p_account_id AND operator_user_id = p_operator_user_id AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'A support request is already pending' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.tenant_support_requests (account_id, operator_user_id, reason)
    VALUES (p_account_id, p_operator_user_id, v_reason) RETURNING id INTO v_request_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_account_name, p_operator_user_id, 'tenant_support_requested',
      jsonb_build_object('request_id', v_request_id, 'reason', v_reason));
  RETURN v_request_id;
END;
$$;
REVOKE ALL ON FUNCTION public.create_tenant_support_request(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_tenant_support_request(uuid, uuid, text) TO service_role;

CREATE FUNCTION public.create_authorized_support_session(
  p_account_id uuid,
  p_operator_user_id uuid,
  p_operator_email text,
  p_reason text,
  p_minutes integer
) RETURNS SETOF public.platform_support_sessions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_account_name text;
  v_state text;
  v_request_id uuid;
  v_approval_expires timestamptz;
  v_session public.platform_support_sessions%ROWTYPE;
BEGIN
  IF p_operator_user_id IS NULL OR p_operator_email IS NULL OR btrim(p_operator_email) = ''
     OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 3 AND 300
     OR p_minutes IS NULL OR p_minutes NOT BETWEEN 5 AND 480 THEN
    RAISE EXCEPTION 'Invalid support session' USING ERRCODE = '22023';
  END IF;
  SELECT name INTO v_account_name FROM public.accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023'; END IF;
  SELECT state INTO v_state FROM public.tenant_support_lifecycle WHERE account_id = p_account_id;
  IF v_state = 'delivered' THEN
    SELECT id, expires_at INTO v_request_id, v_approval_expires
      FROM public.tenant_support_requests
      WHERE account_id = p_account_id AND operator_user_id = p_operator_user_id
        AND status = 'approved' AND expires_at > now()
      ORDER BY expires_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Support authorization required' USING ERRCODE = '42501'; END IF;
  ELSIF v_state IS DISTINCT FROM 'setup' THEN
    RAISE EXCEPTION 'Support authorization required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.platform_support_sessions SET revoked_at = now()
    WHERE account_id = p_account_id AND operator_user_id = p_operator_user_id AND revoked_at IS NULL;
  INSERT INTO public.platform_support_sessions
    (account_id, operator_user_id, operator_email, reason, expires_at, support_request_id)
    VALUES (p_account_id, p_operator_user_id, lower(btrim(p_operator_email)), btrim(p_reason),
      LEAST(now() + make_interval(mins => p_minutes), COALESCE(v_approval_expires, 'infinity'::timestamptz)), v_request_id)
    RETURNING * INTO v_session;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_account_name, p_operator_user_id, 'support_session_started',
      jsonb_build_object('session_id', v_session.id, 'request_id', v_request_id,
        'reason', v_session.reason, 'expires_at', v_session.expires_at, 'operator_email', v_session.operator_email));
  RETURN NEXT v_session;
END;
$$;
REVOKE ALL ON FUNCTION public.create_authorized_support_session(uuid, uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_authorized_support_session(uuid, uuid, text, text, integer) TO service_role;
