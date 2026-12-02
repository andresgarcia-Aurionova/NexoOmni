-- Auth email is authoritative for the platform allowlist; profile email is not.
-- Only verified server routes can invoke this cross-account identity lookup.
CREATE FUNCTION public.get_support_request_operators(p_account_id uuid, p_operator_ids uuid[])
RETURNS TABLE (user_id uuid, full_name text, email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, p.full_name::text, u.email::text
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.user_id = u.id
  WHERE u.id = ANY(p_operator_ids)
    AND (
      EXISTS (SELECT 1 FROM public.tenant_support_requests r
              WHERE r.account_id = p_account_id AND r.operator_user_id = u.id)
      OR EXISTS (SELECT 1 FROM public.tenant_destructive_requests d
                 WHERE d.account_id = p_account_id AND d.operator_user_id = u.id)
    );
$$;
REVOKE ALL ON FUNCTION public.get_support_request_operators(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_support_request_operators(uuid, uuid[]) TO service_role;
