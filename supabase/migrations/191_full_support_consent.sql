-- Full-access decisions use a separate RPC so summary consent cannot be
-- mistaken for authorization to enter the tenant.
CREATE FUNCTION public.decide_full_support_request(
  p_request_id uuid, p_approve boolean, p_expires_at timestamptz DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_request public.tenant_support_requests%ROWTYPE;
  v_account_name text;
  v_now timestamptz;
BEGIN
  IF auth.uid() IS NULL OR p_approve IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_request FROM public.tenant_support_requests
    WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_account_member(v_request.account_id, 'admin')
     OR v_request.access_scope <> 'full' THEN
    RAISE EXCEPTION 'Request not available' USING ERRCODE = '42501';
  END IF;
  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'Request already decided' USING ERRCODE = '22023';
  END IF;

  -- The decision can wait on another transaction after it started.
  v_now := clock_timestamp();
  IF p_approve AND (p_expires_at IS NULL OR p_expires_at <= v_now) THEN
    RAISE EXCEPTION 'Invalid expiration' USING ERRCODE = '22023';
  END IF;
  IF NOT p_approve AND p_expires_at IS NOT NULL THEN
    RAISE EXCEPTION 'Rejection cannot have an expiration' USING ERRCODE = '22023';
  END IF;

  UPDATE public.tenant_support_requests
    SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
        decided_at = v_now, decided_by = auth.uid(),
        expires_at = CASE WHEN p_approve THEN p_expires_at ELSE NULL END
    WHERE id = p_request_id;
  SELECT name INTO STRICT v_account_name FROM public.accounts WHERE id = v_request.account_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (v_request.account_id, v_account_name, auth.uid(),
      CASE WHEN p_approve THEN 'tenant_support_approved' ELSE 'tenant_support_rejected' END,
      jsonb_build_object('request_id', p_request_id, 'operator_user_id', v_request.operator_user_id,
        'access_scope', 'full', 'expires_at', CASE WHEN p_approve THEN p_expires_at ELSE NULL END));
END;
$$;
REVOKE ALL ON FUNCTION public.decide_full_support_request(uuid, boolean, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decide_full_support_request(uuid, boolean, timestamptz)
  TO authenticated;
