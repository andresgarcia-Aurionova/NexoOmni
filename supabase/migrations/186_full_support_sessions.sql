-- These sessions do not themselves grant tenant membership or RLS access.
-- Only verified platform routes may invoke these functions using service_role.
CREATE TABLE public.platform_full_support_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  operator_user_id uuid NOT NULL REFERENCES auth.users(id),
  support_request_id uuid REFERENCES public.tenant_support_requests(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  closed_at timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX platform_full_support_sessions_operator_idx
  ON public.platform_full_support_sessions (operator_user_id, account_id, expires_at)
  WHERE closed_at IS NULL;
ALTER TABLE public.platform_full_support_sessions ENABLE ROW LEVEL SECURITY;
-- No client policies; routes must authenticate platform operators explicitly.
REVOKE ALL ON public.platform_full_support_sessions FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.create_full_support_request(
  p_account_id uuid, p_operator_user_id uuid, p_reason text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text; v_state text; v_request_id uuid; v_reason text := btrim(p_reason);
BEGIN
  IF p_operator_user_id IS NULL OR v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'Invalid support request' USING ERRCODE = '22023';
  END IF;
  SELECT name INTO v_name FROM public.accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023'; END IF;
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
  INSERT INTO public.tenant_support_requests(account_id, operator_user_id, reason, access_scope)
    VALUES (p_account_id, p_operator_user_id, v_reason, 'full') RETURNING id INTO v_request_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_name, p_operator_user_id, 'tenant_support_requested',
      jsonb_build_object('request_id', v_request_id, 'reason', v_reason, 'access_scope', 'full'));
  RETURN v_request_id;
END;
$$;
REVOKE ALL ON FUNCTION public.create_full_support_request(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_full_support_request(uuid, uuid, text) TO service_role;

CREATE FUNCTION public.open_full_support_session(
  p_account_id uuid, p_operator_user_id uuid, p_request_id uuid, p_reason text, p_minutes integer
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_name text;
  v_state text;
  v_expiry timestamptz;
  v_id uuid;
  v_now timestamptz;
BEGIN
  IF p_operator_user_id IS NULL OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 3 AND 300
     OR p_minutes IS NULL OR p_minutes NOT BETWEEN 5 AND 480 THEN
    RAISE EXCEPTION 'Invalid support session' USING ERRCODE = '22023';
  END IF;
  -- Serialize against lifecycle changes without blocking audit foreign-key checks.
  SELECT name INTO v_name FROM public.accounts WHERE id = p_account_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023'; END IF;
  SELECT state INTO v_state FROM public.tenant_support_lifecycle WHERE account_id = p_account_id;
  IF v_state = 'delivered' THEN
    SELECT expires_at INTO v_expiry FROM public.tenant_support_requests
      WHERE id = p_request_id AND account_id = p_account_id AND operator_user_id = p_operator_user_id
        AND status = 'approved' AND access_scope = 'full' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Full support authorization required' USING ERRCODE = '42501'; END IF;
  ELSIF v_state = 'setup' AND p_request_id IS NULL THEN
    v_expiry := 'infinity'::timestamptz;
  ELSE
    RAISE EXCEPTION 'Full support authorization required' USING ERRCODE = '42501';
  END IF;
  -- Check expiry after acquiring locks, not at transaction start.
  v_now := clock_timestamp();
  IF v_expiry <= v_now THEN
    RAISE EXCEPTION 'Full support authorization required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.platform_full_support_sessions SET closed_at = v_now
    WHERE account_id = p_account_id AND operator_user_id = p_operator_user_id AND closed_at IS NULL;
  INSERT INTO public.platform_full_support_sessions(account_id, operator_user_id, support_request_id, reason, created_at, expires_at)
    VALUES (p_account_id, p_operator_user_id, p_request_id, btrim(p_reason),
      v_now, LEAST(v_now + make_interval(mins => p_minutes), v_expiry))
    RETURNING id INTO v_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_name, p_operator_user_id, 'full_support_session_started',
      jsonb_build_object('session_id', v_id, 'request_id', p_request_id,
        'reason', btrim(p_reason), 'expires_at', LEAST(v_now + make_interval(mins => p_minutes), v_expiry)));
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.open_full_support_session(uuid, uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_full_support_session(uuid, uuid, uuid, text, integer) TO service_role;

CREATE FUNCTION public.get_full_support_session(
  p_session_id uuid, p_account_id uuid, p_operator_user_id uuid
) RETURNS TABLE (id uuid, account_id uuid, expires_at timestamptz, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.account_id, s.expires_at, s.reason
  FROM public.platform_full_support_sessions s
  JOIN public.tenant_support_lifecycle l ON l.account_id = s.account_id
  LEFT JOIN public.tenant_support_requests r
    ON r.id = s.support_request_id AND r.account_id = s.account_id AND r.operator_user_id = s.operator_user_id
  WHERE s.id = p_session_id AND s.account_id = p_account_id AND s.operator_user_id = p_operator_user_id
    AND s.closed_at IS NULL AND s.expires_at > statement_timestamp() AND s.created_at >= l.updated_at
    AND ((l.state = 'setup' AND s.support_request_id IS NULL)
      OR (l.state = 'delivered' AND r.access_scope = 'full' AND r.status = 'approved' AND r.expires_at > statement_timestamp()));
$$;
REVOKE ALL ON FUNCTION public.get_full_support_session(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_full_support_session(uuid, uuid, uuid) TO service_role;

CREATE FUNCTION public.close_full_support_session(
  p_session_id uuid, p_account_id uuid, p_operator_user_id uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text;
BEGIN
  SELECT name INTO v_name FROM public.accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023'; END IF;
  UPDATE public.platform_full_support_sessions SET closed_at = now()
    WHERE id = p_session_id AND account_id = p_account_id AND operator_user_id = p_operator_user_id AND closed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Session not available' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_name, p_operator_user_id, 'full_support_session_closed',
      jsonb_build_object('session_id', p_session_id));
END;
$$;
REVOKE ALL ON FUNCTION public.close_full_support_session(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_full_support_session(uuid, uuid, uuid) TO service_role;
