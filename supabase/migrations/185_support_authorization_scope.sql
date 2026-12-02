-- Existing approvals were presented as summary-only and must never become
-- permission to enter the full tenant. No route creates full-access requests yet.
ALTER TABLE public.tenant_support_requests
  ADD COLUMN access_scope text NOT NULL DEFAULT 'summary'
  CHECK (access_scope IN ('summary', 'full'));

-- Based on the latest definition in 175. Full access requires a separate,
-- explicit customer consent flow; the existing interface only describes
-- summary access. Revocation remains available for every scope.
CREATE OR REPLACE FUNCTION public.decide_tenant_support_request(
  p_request_id uuid, p_approve boolean, p_expires_at timestamptz DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_request public.tenant_support_requests%ROWTYPE;
  v_account_name text;
BEGIN
  IF auth.uid() IS NULL OR p_approve IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_request FROM public.tenant_support_requests
    WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_account_member(v_request.account_id, 'admin') THEN
    RAISE EXCEPTION 'Request not available' USING ERRCODE = '42501';
  END IF;
  IF v_request.access_scope <> 'summary' THEN
    RAISE EXCEPTION 'Request requires a separate consent flow' USING ERRCODE = '42501';
  END IF;
  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'Request already decided' USING ERRCODE = '22023';
  END IF;
  IF p_approve AND (p_expires_at IS NULL OR p_expires_at <= now()) THEN
    RAISE EXCEPTION 'Invalid expiration' USING ERRCODE = '22023';
  END IF;
  IF NOT p_approve AND p_expires_at IS NOT NULL THEN
    RAISE EXCEPTION 'Rejection cannot have an expiration' USING ERRCODE = '22023';
  END IF;
  UPDATE public.tenant_support_requests
    SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
        decided_at = now(), decided_by = auth.uid(),
        expires_at = CASE WHEN p_approve THEN p_expires_at ELSE NULL END
    WHERE id = p_request_id;
  SELECT name INTO STRICT v_account_name FROM public.accounts WHERE id = v_request.account_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (v_request.account_id, v_account_name, auth.uid(),
      CASE WHEN p_approve THEN 'tenant_support_approved' ELSE 'tenant_support_rejected' END,
      jsonb_build_object('request_id', p_request_id, 'operator_user_id', v_request.operator_user_id,
                         'expires_at', CASE WHEN p_approve THEN p_expires_at ELSE NULL END));
END;
$$;

-- Based on the latest definition in 176. This route opens summary sessions
-- only and must not consume a future, different authorization scope.
CREATE OR REPLACE FUNCTION public.create_authorized_support_session(
  p_account_id uuid, p_operator_user_id uuid, p_operator_email text, p_reason text, p_minutes integer
) RETURNS SETOF public.platform_support_sessions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_account_name text;
  v_state text;
  v_request_id uuid;
  v_approval_expires timestamptz;
  v_session public.platform_support_sessions%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF p_operator_user_id IS NULL OR p_operator_email IS NULL OR btrim(p_operator_email) = ''
     OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 3 AND 300
     OR p_minutes IS NULL OR p_minutes NOT BETWEEN 5 AND 480 THEN
    RAISE EXCEPTION 'Invalid support session' USING ERRCODE = '22023';
  END IF;
  -- Serialize against lifecycle changes without blocking audit foreign-key checks.
  SELECT name INTO v_account_name FROM public.accounts WHERE id = p_account_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023'; END IF;
  SELECT state INTO v_state FROM public.tenant_support_lifecycle WHERE account_id = p_account_id;
  IF v_state = 'delivered' THEN
    SELECT id, expires_at INTO v_request_id, v_approval_expires
      FROM public.tenant_support_requests
      WHERE account_id = p_account_id AND operator_user_id = p_operator_user_id
        AND status = 'approved' AND access_scope = 'summary' AND expires_at > clock_timestamp()
      ORDER BY expires_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Support authorization required' USING ERRCODE = '42501'; END IF;
  ELSIF v_state IS DISTINCT FROM 'setup' THEN
    RAISE EXCEPTION 'Support authorization required' USING ERRCODE = '42501';
  END IF;
  -- The approval may expire while waiting for the account or request lock.
  v_now := clock_timestamp();
  IF v_state = 'delivered' AND v_approval_expires <= v_now THEN
    RAISE EXCEPTION 'Support authorization required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.platform_support_sessions SET revoked_at = v_now
    WHERE account_id = p_account_id AND operator_user_id = p_operator_user_id AND revoked_at IS NULL;
  INSERT INTO public.platform_support_sessions
    (account_id, operator_user_id, operator_email, reason, created_at, expires_at, support_request_id)
    VALUES (p_account_id, p_operator_user_id, lower(btrim(p_operator_email)), btrim(p_reason),
      v_now, LEAST(v_now + make_interval(mins => p_minutes), COALESCE(v_approval_expires, 'infinity'::timestamptz)), v_request_id)
    RETURNING * INTO v_session;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_account_name, p_operator_user_id, 'support_session_started',
      jsonb_build_object('session_id', v_session.id, 'request_id', v_request_id,
        'reason', v_session.reason, 'expires_at', v_session.expires_at, 'operator_email', v_session.operator_email));
  RETURN NEXT v_session;
END;
$$;

-- Based on 184. A summary session must remain tied to a summary approval.
CREATE OR REPLACE FUNCTION public.get_authorized_platform_support_session(
  p_account_id uuid, p_operator_user_id uuid
) RETURNS TABLE (
  id uuid,
  account_id uuid,
  operator_email text,
  reason text,
  expires_at timestamptz,
  created_at timestamptz,
  support_request_id uuid
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.account_id, s.operator_email, s.reason, s.expires_at, s.created_at, s.support_request_id
  FROM (
    SELECT ps.* FROM public.platform_support_sessions ps
    WHERE ps.account_id = p_account_id AND ps.operator_user_id = p_operator_user_id
      AND ps.revoked_at IS NULL AND ps.expires_at > statement_timestamp()
    ORDER BY ps.expires_at DESC LIMIT 1
  ) s
  JOIN public.tenant_support_lifecycle l ON l.account_id = s.account_id
  LEFT JOIN public.tenant_support_requests r
    ON r.id = s.support_request_id AND r.account_id = s.account_id
    AND r.operator_user_id = s.operator_user_id
  WHERE s.created_at >= l.updated_at
    AND (
      (l.state = 'setup' AND s.support_request_id IS NULL)
      OR (l.state = 'delivered' AND r.status = 'approved'
          AND r.access_scope = 'summary' AND r.expires_at > statement_timestamp())
    );
$$;
