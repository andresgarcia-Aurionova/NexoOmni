-- Serialize seat checks with other profile changes and subscription updates.
CREATE OR REPLACE FUNCTION public.enforce_account_seat_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_limit INTEGER; v_status TEXT; v_ends_at TIMESTAMPTZ; v_members INTEGER;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.account_id IS NOT DISTINCT FROM OLD.account_id AND NEW.is_active IS NOT DISTINCT FROM OLD.is_active THEN RETURN NEW; END IF;
  SELECT seat_limit, status, ends_at INTO v_limit, v_status, v_ends_at
    FROM account_subscriptions WHERE account_id = NEW.account_id FOR UPDATE;
  IF v_limit IS NULL OR v_status NOT IN ('active', 'trial') OR (v_ends_at IS NOT NULL AND v_ends_at <= NOW()) THEN
    RAISE EXCEPTION 'The account is not active for new members' USING ERRCODE = '42501';
  END IF;
  IF NEW.is_active = FALSE THEN RETURN NEW; END IF;
  SELECT COUNT(*)::INTEGER INTO v_members FROM profiles WHERE account_id = NEW.account_id AND is_active = TRUE AND user_id IS DISTINCT FROM NEW.user_id;
  IF v_members >= v_limit THEN RAISE EXCEPTION 'The contracted user limit (%) has been reached', v_limit USING ERRCODE = '22023'; END IF;
  RETURN NEW;
END;
$$;
