-- Revoking only anon/authenticated leaves PostgreSQL's PUBLIC execute grant
-- effective. Maintenance must be reachable only by the server's service role.
REVOKE ALL ON FUNCTION public.wipe_tenant_operational_data(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purge_old_messages() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wipe_tenant_operational_data(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.purge_old_messages() TO service_role;
