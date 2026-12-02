-- Summary support authorization only. This function does not grant tenant
-- membership or permission to access the full tenant.
CREATE FUNCTION public.get_authorized_platform_support_session(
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
      AND ps.revoked_at IS NULL AND ps.expires_at > now()
    ORDER BY ps.expires_at DESC LIMIT 1
  ) s
  JOIN public.tenant_support_lifecycle l ON l.account_id = s.account_id
  LEFT JOIN public.tenant_support_requests r
    ON r.id = s.support_request_id AND r.account_id = s.account_id
    AND r.operator_user_id = s.operator_user_id
  WHERE s.created_at >= l.updated_at
    AND (
      (l.state = 'setup' AND s.support_request_id IS NULL)
      OR (l.state = 'delivered' AND r.status = 'approved' AND r.expires_at > now())
    );
$$;
REVOKE ALL ON FUNCTION public.get_authorized_platform_support_session(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_authorized_platform_support_session(uuid, uuid) TO service_role;
