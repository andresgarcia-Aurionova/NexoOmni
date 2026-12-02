-- Records explicit, action-specific owner decisions. This migration alone
-- does not alter any deletion path or grant access to tenant data.
CREATE TABLE public.tenant_destructive_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  operator_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('wipe_data', 'delete_contact', 'delete_account')),
  target_contact_id uuid,
  target_contact_snapshot jsonb,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 300),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'revoked', 'consumed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  expires_at timestamptz,
  consumed_at timestamptz,
  CHECK ((action = 'delete_contact') = (target_contact_id IS NOT NULL)),
  CHECK ((action = 'delete_contact') = (target_contact_snapshot IS NOT NULL)),
  CHECK (
    (status = 'pending' AND decided_at IS NULL AND expires_at IS NULL AND consumed_at IS NULL)
    OR (status = 'rejected' AND decided_at IS NOT NULL AND expires_at IS NULL AND consumed_at IS NULL)
    OR (status IN ('approved', 'revoked') AND decided_at IS NOT NULL AND expires_at IS NOT NULL AND consumed_at IS NULL)
    OR (status = 'consumed' AND decided_at IS NOT NULL AND expires_at IS NOT NULL AND consumed_at IS NOT NULL)
  )
);
CREATE INDEX tenant_destructive_requests_account_created_idx
  ON public.tenant_destructive_requests (account_id, created_at DESC);
ALTER TABLE public.tenant_destructive_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_destructive_requests_owner_select ON public.tenant_destructive_requests
  FOR SELECT TO authenticated USING (
    public.is_account_member(account_id, 'owner')
    AND EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = account_id AND a.owner_user_id = auth.uid())
  );
-- Writes are restricted to service role and the owner-checked RPC below.

CREATE FUNCTION public.create_tenant_destructive_request(
  p_account_id uuid, p_operator_user_id uuid, p_action text, p_target_contact_id uuid, p_reason text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_account_name text;
  v_state text;
  v_request_id uuid;
  v_reason text := btrim(p_reason);
  v_contact public.contacts%ROWTYPE;
BEGIN
  IF p_operator_user_id IS NULL OR p_action IS NULL
     OR p_action NOT IN ('wipe_data', 'delete_contact', 'delete_account')
     OR ((p_action = 'delete_contact') <> (p_target_contact_id IS NOT NULL))
     OR v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'Invalid destructive request' USING ERRCODE = '22023';
  END IF;
  SELECT name INTO v_account_name FROM public.accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023'; END IF;
  SELECT state INTO v_state FROM public.tenant_support_lifecycle WHERE account_id = p_account_id;
  IF v_state IS DISTINCT FROM 'delivered' THEN
    RAISE EXCEPTION 'Account has not been delivered' USING ERRCODE = '22023';
  END IF;
  IF p_action = 'delete_contact' THEN
    SELECT * INTO v_contact FROM public.contacts
      WHERE id = p_target_contact_id AND account_id = p_account_id AND deleted_at IS NOT NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Archived contact not available' USING ERRCODE = '22023'; END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tenant_destructive_requests
      WHERE account_id = p_account_id AND operator_user_id = p_operator_user_id AND action = p_action
        AND target_contact_id IS NOT DISTINCT FROM p_target_contact_id AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'A matching request is already pending' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.tenant_destructive_requests (account_id, operator_user_id, action, target_contact_id, target_contact_snapshot, reason)
    VALUES (p_account_id, p_operator_user_id, p_action, p_target_contact_id,
      CASE WHEN p_action = 'delete_contact' THEN
        jsonb_build_object('name', v_contact.name, 'phone', v_contact.phone, 'deleted_at', v_contact.deleted_at)
      END, v_reason) RETURNING id INTO v_request_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (p_account_id, v_account_name, p_operator_user_id, 'tenant_destructive_requested',
      jsonb_build_object('request_id', v_request_id, 'operation', p_action, 'target_contact_id', p_target_contact_id, 'reason', v_reason));
  RETURN v_request_id;
END;
$$;
REVOKE ALL ON FUNCTION public.create_tenant_destructive_request(uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_tenant_destructive_request(uuid, uuid, text, uuid, text) TO service_role;

CREATE FUNCTION public.decide_tenant_destructive_request(
  p_request_id uuid, p_decision text, p_expires_at timestamptz DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_request public.tenant_destructive_requests%ROWTYPE;
  v_account_name text;
  v_contact public.contacts%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approve', 'reject', 'revoke') THEN
    RAISE EXCEPTION 'Invalid decision' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_request FROM public.tenant_destructive_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_account_member(v_request.account_id, 'owner')
     OR NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = v_request.account_id AND owner_user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Request not available' USING ERRCODE = '42501';
  END IF;
  IF p_decision = 'approve' THEN
    IF v_request.status <> 'pending' OR p_expires_at IS NULL OR p_expires_at <= now() THEN
      RAISE EXCEPTION 'Invalid approval' USING ERRCODE = '22023';
    END IF;
    IF v_request.action = 'delete_contact' THEN
      SELECT * INTO v_contact FROM public.contacts
        WHERE id = v_request.target_contact_id AND account_id = v_request.account_id FOR UPDATE;
      IF NOT FOUND OR v_contact.deleted_at IS NULL
        OR v_contact.name IS DISTINCT FROM v_request.target_contact_snapshot->>'name'
        OR v_contact.phone IS DISTINCT FROM v_request.target_contact_snapshot->>'phone'
        OR v_contact.deleted_at IS DISTINCT FROM (v_request.target_contact_snapshot->>'deleted_at')::timestamptz THEN
        RAISE EXCEPTION 'Contact changed since the request' USING ERRCODE = '22023';
      END IF;
    END IF;
    IF p_expires_at <= clock_timestamp() THEN
      RAISE EXCEPTION 'Invalid approval' USING ERRCODE = '22023';
    END IF;
    UPDATE public.tenant_destructive_requests SET status = 'approved', decided_at = now(),
      decided_by = auth.uid(), expires_at = p_expires_at WHERE id = p_request_id;
  ELSIF p_decision = 'reject' THEN
    IF v_request.status <> 'pending' OR p_expires_at IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid rejection' USING ERRCODE = '22023';
    END IF;
    UPDATE public.tenant_destructive_requests SET status = 'rejected', decided_at = now(),
      decided_by = auth.uid() WHERE id = p_request_id;
  ELSE
    IF v_request.status <> 'approved' OR p_expires_at IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid revocation' USING ERRCODE = '22023';
    END IF;
    UPDATE public.tenant_destructive_requests SET status = 'revoked' WHERE id = p_request_id;
  END IF;
  SELECT name INTO STRICT v_account_name FROM public.accounts WHERE id = v_request.account_id;
  INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
    VALUES (v_request.account_id, v_account_name, auth.uid(), 'tenant_destructive_' || p_decision,
      jsonb_build_object('request_id', p_request_id, 'operator_user_id', v_request.operator_user_id,
        'operation', v_request.action, 'target_contact_id', v_request.target_contact_id, 'expires_at', p_expires_at));
END;
$$;
REVOKE ALL ON FUNCTION public.decide_tenant_destructive_request(uuid, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_tenant_destructive_request(uuid, text, timestamptz) TO authenticated;

-- Check and consume approval in the same transaction as the irreversible
-- operation. The account lock serializes this with lifecycle transitions.
CREATE FUNCTION public.execute_tenant_destructive_action(
  p_account_id uuid, p_operator_user_id uuid, p_operator_email text,
  p_action text, p_target_contact_id uuid, p_request_id uuid, p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_account public.accounts%ROWTYPE;
  v_state text;
  v_request public.tenant_destructive_requests%ROWTYPE;
  v_contact public.contacts%ROWTYPE;
  v_summary jsonb;
  v_conversations integer;
  v_members integer;
BEGIN
  IF p_operator_user_id IS NULL OR p_operator_email IS NULL OR btrim(p_operator_email) = ''
     OR p_action IS NULL OR p_action NOT IN ('wipe_data', 'delete_contact', 'delete_account')
     OR ((p_action = 'delete_contact') <> (p_target_contact_id IS NOT NULL))
     OR (p_reason IS NOT NULL AND char_length(p_reason) > 300) THEN
    RAISE EXCEPTION 'Invalid destructive action' USING ERRCODE = '22023';
  END IF;
  -- The owner's decision locks the request before writing an audit FK.
  SELECT * INTO v_account FROM public.accounts WHERE id = p_account_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found' USING ERRCODE = '22023'; END IF;
  SELECT state INTO v_state FROM public.tenant_support_lifecycle WHERE account_id = p_account_id;
  IF v_state IS DISTINCT FROM 'setup' THEN
    SELECT * INTO v_request FROM public.tenant_destructive_requests
      WHERE id = p_request_id AND account_id = p_account_id AND operator_user_id = p_operator_user_id
        AND action = p_action AND target_contact_id IS NOT DISTINCT FROM p_target_contact_id
        AND status = 'approved' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Owner confirmation required' USING ERRCODE = '42501'; END IF;
    IF v_request.expires_at <= clock_timestamp() THEN
      RAISE EXCEPTION 'Owner confirmation required' USING ERRCODE = '42501';
    END IF;
    UPDATE public.tenant_destructive_requests SET status = 'consumed', consumed_at = clock_timestamp() WHERE id = v_request.id;
  END IF;

  IF p_action = 'wipe_data' THEN
    v_summary := public.wipe_tenant_operational_data(p_account_id);
    INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
      VALUES (p_account_id, v_account.name, p_operator_user_id, 'tenant_data_wiped',
        jsonb_build_object('request_id', v_request.id, 'summary', v_summary));
    RETURN jsonb_build_object('summary', v_summary);
  ELSIF p_action = 'delete_contact' THEN
    SELECT * INTO v_contact FROM public.contacts
      WHERE id = p_target_contact_id AND account_id = p_account_id FOR UPDATE;
    IF NOT FOUND OR v_contact.deleted_at IS NULL THEN
      RAISE EXCEPTION 'Archived contact not available' USING ERRCODE = '22023';
    END IF;
    IF v_state IS DISTINCT FROM 'setup' AND (
      v_contact.name IS DISTINCT FROM v_request.target_contact_snapshot->>'name'
        OR v_contact.phone IS DISTINCT FROM v_request.target_contact_snapshot->>'phone'
        OR v_contact.deleted_at IS DISTINCT FROM (v_request.target_contact_snapshot->>'deleted_at')::timestamptz
        OR v_request.expires_at <= clock_timestamp()
    ) THEN
      RAISE EXCEPTION 'Owner confirmation no longer matches the contact' USING ERRCODE = '42501';
    END IF;
    SELECT count(*) INTO v_conversations FROM public.conversations
      WHERE account_id = p_account_id AND contact_id = p_target_contact_id;
    INSERT INTO public.contact_audit_log(account_id, contact_id, actor_user_id, action, reason, snapshot)
      VALUES (p_account_id, p_target_contact_id, p_operator_user_id, 'deleted', p_reason,
        jsonb_build_object('name', v_contact.name, 'phone', v_contact.phone, 'email', v_contact.email,
          'company', v_contact.company, 'operator_email', p_operator_email, 'deleted_conversations', v_conversations,
          'request_id', v_request.id));
    DELETE FROM public.contacts WHERE id = p_target_contact_id AND account_id = p_account_id;
    RETURN jsonb_build_object('deleted', true, 'conversations_removed', v_conversations);
  ELSE
    IF v_account.owner_user_id = p_operator_user_id THEN
      RAISE EXCEPTION 'Cannot delete own platform account' USING ERRCODE = '22023';
    END IF;
    SELECT count(*) INTO v_members FROM public.profiles WHERE account_id = p_account_id;
    IF v_members <> 1 THEN RAISE EXCEPTION 'Account must have exactly one member' USING ERRCODE = '22023'; END IF;
    INSERT INTO public.platform_commercial_audit(account_id, account_name, actor_user_id, action, details)
      VALUES (NULL, v_account.name, p_operator_user_id, 'account_deleted',
        jsonb_build_object('deleted_account_id', p_account_id, 'owner_user_id', v_account.owner_user_id, 'request_id', v_request.id));
    DELETE FROM public.accounts WHERE id = p_account_id;
    RETURN jsonb_build_object('owner_user_id', v_account.owner_user_id);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.execute_tenant_destructive_action(uuid, uuid, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_tenant_destructive_action(uuid, uuid, text, text, uuid, uuid, text) TO service_role;
