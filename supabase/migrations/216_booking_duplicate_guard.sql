ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS booking_scope_key text,
  ADD COLUMN IF NOT EXISTS booking_service_key text;

UPDATE public.appointments
SET booking_scope_key = COALESCE(
    booking_scope_key,
    CASE WHEN reservation_restaurant IS NOT NULL
      THEN 'restaurant_' || lower(reservation_restaurant) END
  ),
  booking_service_key = COALESCE(
    booking_service_key,
    CASE WHEN reservation_restaurant IS NOT NULL
      THEN 'restaurant_reservation' END
  )
WHERE reservation_restaurant IS NOT NULL
  AND (booking_scope_key IS NULL OR booking_service_key IS NULL);

CREATE INDEX IF NOT EXISTS appointments_booking_identity_idx
  ON public.appointments(account_id, contact_id, booking_scope_key, booking_service_key, starts_at)
  WHERE status <> 'cancelled' AND contact_id IS NOT NULL;

CREATE TABLE public.booking_request_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  request_key text NOT NULL CHECK (char_length(btrim(request_key)) BETWEEN 1 AND 240),
  source_type text NOT NULL CHECK (source_type IN ('appointment', 'flow', 'agendapro', 'voice')),
  source_conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  line_label text,
  scope_key text NOT NULL,
  service_key text NOT NULL,
  title text NOT NULL CHECK (char_length(title) <= 240),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'booked', 'cancelled')),
  booking_reference text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  UNIQUE (account_id, contact_id, request_key)
);

CREATE UNIQUE INDEX booking_request_claims_active_exact_idx
  ON public.booking_request_claims(account_id, contact_id, scope_key, service_key, starts_at)
  WHERE status IN ('pending', 'booked');

CREATE INDEX booking_request_claims_contact_recent_idx
  ON public.booking_request_claims(account_id, contact_id, created_at DESC);

ALTER TABLE public.booking_request_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_request_claims FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.booking_request_claims TO service_role;

COMMENT ON TABLE public.booking_request_claims IS
  'Service-role-only coordination claims preventing duplicate bookings across channels and WhatsApp lines.';

CREATE TABLE public.booking_duplicate_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  request_key text NOT NULL CHECK (char_length(btrim(request_key)) BETWEEN 1 AND 240),
  matched_claim_id uuid REFERENCES public.booking_request_claims(id) ON DELETE SET NULL,
  matched_appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL,
  source_conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  matched_conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('same_request', 'different_scope')),
  line_label text,
  matched_line_label text,
  scope_key text NOT NULL,
  service_key text NOT NULL,
  title text NOT NULL,
  starts_at timestamptz NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, contact_id, request_key)
);

ALTER TABLE public.booking_duplicate_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_duplicate_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.booking_duplicate_events TO service_role;

COMMENT ON TABLE public.booking_duplicate_events IS
  'One audit/notification record per blocked duplicate booking attempt.';

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'conversation_assigned',
    'conversation_transferred',
    'incoming_message',
    'negative_sentiment',
    'call_follow_up',
    'nexo_memory_alert',
    'task_reminder',
    'agendapro_unconfirmed_appointment',
    'ai_credit_balance_10',
    'ai_credit_balance_5',
    'critical_case',
    'duplicate_booking_request'
  ));

CREATE OR REPLACE FUNCTION public.claim_booking_request(
  p_account_id uuid,
  p_request_key text,
  p_contact_id uuid,
  p_source_type text,
  p_source_conversation_id uuid,
  p_line_label text,
  p_scope_key text,
  p_service_key text,
  p_title text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_created_by uuid,
  p_allow_different_scope boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope text := lower(btrim(p_scope_key));
  v_service text := lower(btrim(p_service_key));
  v_request public.booking_request_claims%ROWTYPE;
  v_match public.booking_request_claims%ROWTYPE;
  v_appointment public.appointments%ROWTYPE;
  v_event public.booking_duplicate_events%ROWTYPE;
  v_kind text;
  v_alert_body jsonb;
  v_contact_exists boolean;
  v_event_created boolean := false;
BEGIN
  IF p_request_key IS NULL OR char_length(btrim(p_request_key)) = 0 THEN
    RAISE EXCEPTION 'request_key is required' USING ERRCODE = '22023';
  END IF;
  IF v_scope = '' OR v_service = '' THEN
    RAISE EXCEPTION 'scope and service are required' USING ERRCODE = '22023';
  END IF;
  IF p_source_type NOT IN ('appointment', 'flow', 'agendapro', 'voice') THEN
    RAISE EXCEPTION 'invalid booking source' USING ERRCODE = '22023';
  END IF;
  IF p_ends_at <= p_starts_at THEN
    RAISE EXCEPTION 'invalid booking range' USING ERRCODE = '22023';
  END IF;
  IF auth.role() = 'authenticated' AND NOT is_account_member(p_account_id, 'agent') THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF auth.role() = 'authenticated' AND p_created_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'created_by must be the current user' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.contacts WHERE id = p_contact_id AND account_id = p_account_id
  ) INTO v_contact_exists;
  IF NOT v_contact_exists THEN
    RAISE EXCEPTION 'contact does not belong to account' USING ERRCODE = '22023';
  END IF;
  IF p_source_conversation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.conversations
    WHERE id = p_source_conversation_id
      AND account_id = p_account_id
      AND contact_id = p_contact_id
  ) THEN
    RAISE EXCEPTION 'conversation does not belong to contact' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_account_id::text), hashtext(p_contact_id::text));

  SELECT * INTO v_request
  FROM public.booking_request_claims
  WHERE account_id = p_account_id
    AND contact_id = p_contact_id
    AND request_key = p_request_key
  FOR UPDATE;
  IF FOUND AND v_request.status IN ('pending', 'booked') THEN
    RETURN jsonb_build_object(
      'outcome', CASE WHEN v_request.status = 'booked' THEN 'owned_booked' ELSE 'owned_pending' END,
      'claim_id', v_request.id,
      'booking_reference', v_request.booking_reference
    );
  END IF;

  UPDATE public.booking_request_claims
  SET status = 'cancelled', updated_at = now()
  WHERE account_id = p_account_id
    AND contact_id = p_contact_id
    AND status = 'pending'
    AND created_at < now() - interval '2 minutes';

  SELECT * INTO v_match
  FROM public.booking_request_claims
  WHERE account_id = p_account_id
    AND contact_id = p_contact_id
    AND scope_key = v_scope
    AND service_key = v_service
    AND starts_at = p_starts_at
    AND status IN ('pending', 'booked')
  ORDER BY created_at
  LIMIT 1;

  IF FOUND THEN
    v_kind := 'same_request';
  ELSE
    SELECT * INTO v_appointment
    FROM public.appointments
    WHERE account_id = p_account_id
      AND contact_id = p_contact_id
      AND starts_at = p_starts_at
      AND lower(btrim(booking_scope_key)) = v_scope
      AND lower(btrim(booking_service_key)) = v_service
      AND status <> 'cancelled'
    ORDER BY created_at
    LIMIT 1;
    IF FOUND THEN
      v_kind := 'same_request';
    ELSE
      SELECT * INTO v_match
      FROM public.booking_request_claims
      WHERE account_id = p_account_id
        AND contact_id = p_contact_id
        AND status IN ('pending', 'booked')
        AND created_at >= now() - interval '2 minutes'
        AND (scope_key <> v_scope OR service_key <> v_service)
      ORDER BY created_at DESC
      LIMIT 1;
      IF FOUND THEN
        v_kind := 'different_scope';
      END IF;
    END IF;
  END IF;

  IF v_kind IS NOT NULL AND NOT (v_kind = 'different_scope' AND p_allow_different_scope) THEN
    INSERT INTO public.booking_duplicate_events (
      account_id, contact_id, request_key, matched_claim_id, matched_appointment_id,
      source_conversation_id, matched_conversation_id, kind, line_label,
      matched_line_label, scope_key, service_key, title, starts_at, details
    ) VALUES (
      p_account_id, p_contact_id, p_request_key, v_match.id, v_appointment.id,
      p_source_conversation_id, v_match.source_conversation_id, v_kind, p_line_label,
      v_match.line_label, v_scope, v_service, left(p_title, 240), p_starts_at,
      jsonb_build_object(
        'source_type', p_source_type,
        'line_label', p_line_label,
        'scope_key', v_scope,
        'service_key', v_service,
        'matched_line_label', v_match.line_label,
        'matched_scope_key', v_match.scope_key,
        'matched_service_key', v_match.service_key,
        'matched_title', v_match.title,
        'title', p_title,
        'starts_at', p_starts_at
      )
    )
    ON CONFLICT (account_id, contact_id, request_key) DO NOTHING
    RETURNING * INTO v_event;

    v_event_created := FOUND;
    IF v_event_created THEN
      v_alert_body := jsonb_build_object(
        'event_id', v_event.id,
        'kind', v_kind,
        'conversation_id', p_source_conversation_id,
        'matched_conversation_id', v_match.source_conversation_id,
        'line_label', p_line_label,
        'matched_line_label', v_match.line_label,
        'scope_key', v_scope,
        'matched_scope_key', v_match.scope_key,
        'service_key', v_service,
        'matched_service_key', v_match.service_key,
        'title', p_title,
        'starts_at', p_starts_at
      );
      INSERT INTO public.notifications (
        account_id, user_id, type, conversation_id, contact_id, title, body
      )
      SELECT p_account_id, profile.user_id, 'duplicate_booking_request',
        p_source_conversation_id, p_contact_id, 'duplicate_booking_request',
        v_alert_body::text
      FROM public.profiles profile
      JOIN public.member_presence presence ON presence.user_id = profile.user_id
      WHERE profile.account_id = p_account_id
        AND profile.is_active = true
        AND CASE profile.account_role
          WHEN 'owner' THEN 5
          WHEN 'admin' THEN 4
          WHEN 'supervisor' THEN 3
          WHEN 'agent' THEN 2
          ELSE 0
        END >= 2
        AND presence.account_id = p_account_id
        AND presence.status = 'online'
        AND presence.last_seen_at >= now() - interval '75 seconds';
    END IF;

    RETURN jsonb_build_object(
      'outcome', 'duplicate',
      'kind', v_kind,
      'event_id', v_event.id,
      'matched_claim_id', v_match.id,
      'matched_appointment_id', v_appointment.id,
      'matched_conversation_id', v_match.source_conversation_id,
      'line_label', p_line_label,
      'matched_line_label', v_match.line_label,
      'scope_key', v_scope,
      'matched_scope_key', v_match.scope_key,
      'service_key', v_service,
      'matched_service_key', v_match.service_key,
      'matched_title', v_match.title,
      'starts_at', p_starts_at
    );
  END IF;

  IF v_request.id IS NOT NULL THEN
    UPDATE public.booking_request_claims
    SET contact_id = p_contact_id,
        source_type = p_source_type,
        source_conversation_id = p_source_conversation_id,
        line_label = p_line_label,
        scope_key = v_scope,
        service_key = v_service,
        title = left(p_title, 240),
        starts_at = p_starts_at,
        ends_at = p_ends_at,
        status = 'pending',
        booking_reference = null,
        created_by = p_created_by,
        created_at = now(),
        updated_at = now()
    WHERE id = v_request.id
    RETURNING * INTO v_request;
  ELSE
    INSERT INTO public.booking_request_claims (
      account_id, contact_id, request_key, source_type, source_conversation_id,
      line_label, scope_key, service_key, title, starts_at, ends_at, created_by
    ) VALUES (
      p_account_id, p_contact_id, p_request_key, p_source_type, p_source_conversation_id,
      p_line_label, v_scope, v_service, left(p_title, 240), p_starts_at, p_ends_at, p_created_by
    )
    RETURNING * INTO v_request;
  END IF;

  RETURN jsonb_build_object(
    'outcome', 'claimed',
    'claim_id', v_request.id,
    'scope_key', v_request.scope_key,
    'service_key', v_request.service_key,
    'starts_at', v_request.starts_at
  );
END;
$$;

ALTER FUNCTION public.claim_booking_request(
  uuid, text, uuid, text, uuid, text, text, text, text, timestamptz, timestamptz, uuid, boolean
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_booking_request(
  uuid, text, uuid, text, uuid, text, text, text, text, timestamptz, timestamptz, uuid, boolean
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_booking_request(
  uuid, text, uuid, text, uuid, text, text, text, text, timestamptz, timestamptz, uuid, boolean
) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.complete_booking_request(
  p_claim_id uuid,
  p_booking_reference text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claim public.booking_request_claims%ROWTYPE;
BEGIN
  SELECT * INTO v_claim
  FROM public.booking_request_claims
  WHERE id = p_claim_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'booking claim not found' USING ERRCODE = 'P0002';
  END IF;
  IF auth.role() = 'authenticated' AND NOT is_account_member(v_claim.account_id, 'agent') THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE public.booking_request_claims
  SET status = 'booked',
      booking_reference = left(p_booking_reference, 240),
      updated_at = now()
  WHERE id = v_claim.id
    AND status = 'pending';
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_booking_request(
  p_claim_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claim public.booking_request_claims%ROWTYPE;
BEGIN
  SELECT * INTO v_claim
  FROM public.booking_request_claims
  WHERE id = p_claim_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF auth.role() = 'authenticated' AND NOT is_account_member(v_claim.account_id, 'agent') THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE public.booking_request_claims
  SET status = 'cancelled', updated_at = now()
  WHERE id = v_claim.id
    AND status = 'pending';
END;
$$;

ALTER FUNCTION public.complete_booking_request(uuid, text) OWNER TO postgres;
ALTER FUNCTION public.cancel_booking_request(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.complete_booking_request(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_booking_request(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_booking_request(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_booking_request(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.release_cancelled_booking_claim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.booking_request_claims
  SET status = 'cancelled', updated_at = now()
  WHERE account_id = COALESCE(NEW.account_id, OLD.account_id)
    AND booking_reference = (CASE WHEN TG_OP = 'DELETE' THEN OLD.id::text ELSE NEW.id::text END)
    AND status = 'booked';
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.release_cancelled_booking_claim() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_cancelled_booking_claim() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER appointments_release_booking_claim_on_cancel
  AFTER UPDATE OF status ON public.appointments
  FOR EACH ROW
  WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.release_cancelled_booking_claim();

CREATE TRIGGER appointments_release_booking_claim_on_delete
  AFTER DELETE ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.release_cancelled_booking_claim();

CREATE OR REPLACE FUNCTION public.sync_rescheduled_booking_claim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.booking_request_claims
  SET starts_at = NEW.starts_at,
      ends_at = NEW.ends_at,
      scope_key = COALESCE(NEW.booking_scope_key, scope_key),
      service_key = COALESCE(NEW.booking_service_key, service_key),
      updated_at = now()
  WHERE account_id = NEW.account_id
    AND booking_reference = NEW.id::text
    AND status = 'booked';
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.sync_rescheduled_booking_claim() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sync_rescheduled_booking_claim() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER appointments_sync_rescheduled_booking_claim
  AFTER UPDATE OF starts_at, ends_at, booking_scope_key, booking_service_key ON public.appointments
  FOR EACH ROW
  WHEN (
    OLD.starts_at IS DISTINCT FROM NEW.starts_at
    OR OLD.ends_at IS DISTINCT FROM NEW.ends_at
    OR OLD.booking_scope_key IS DISTINCT FROM NEW.booking_scope_key
    OR OLD.booking_service_key IS DISTINCT FROM NEW.booking_service_key
  )
  EXECUTE FUNCTION public.sync_rescheduled_booking_claim();

CREATE OR REPLACE FUNCTION public.release_cancelled_agendapro_claim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF lower(COALESCE(NEW.status_name, '')) LIKE '%cancelad%' THEN
    UPDATE public.booking_request_claims
    SET status = 'cancelled', updated_at = now()
    WHERE account_id = NEW.account_id
      AND booking_reference = NEW.agendapro_booking_id
      AND status = 'booked';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.release_cancelled_agendapro_claim() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_cancelled_agendapro_claim() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER agendapro_bookings_release_booking_claim
  AFTER INSERT OR UPDATE OF status_id, status_name ON public.agendapro_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.release_cancelled_agendapro_claim();

CREATE OR REPLACE FUNCTION public.sync_rescheduled_agendapro_claim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.booking_request_claims
  SET starts_at = COALESCE(NEW.start_time, starts_at),
      ends_at = COALESCE(NEW.end_time, ends_at),
      updated_at = now()
  WHERE account_id = NEW.account_id
    AND booking_reference = NEW.agendapro_booking_id
    AND status = 'booked';
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.sync_rescheduled_agendapro_claim() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sync_rescheduled_agendapro_claim() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER agendapro_bookings_sync_rescheduled_booking_claim
  AFTER INSERT OR UPDATE OF start_time, end_time ON public.agendapro_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_rescheduled_agendapro_claim();
