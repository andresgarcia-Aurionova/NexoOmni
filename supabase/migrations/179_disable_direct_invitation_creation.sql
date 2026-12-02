-- The legacy ALL policy allowed direct invitation creation even though the
-- tenant invitation endpoint was disabled. Keep revocation for old links.
DROP POLICY IF EXISTS account_invitations_modify ON public.account_invitations;
CREATE POLICY account_invitations_delete ON public.account_invitations
  FOR DELETE TO authenticated USING (public.is_account_member(account_id, 'admin'));
