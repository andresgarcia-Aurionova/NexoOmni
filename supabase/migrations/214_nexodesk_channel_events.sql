-- NexoDesk channel events and replies.
-- Additive only: existing generic/n8n endpoints, deliveries and policies are unchanged.

ALTER TABLE public.webhook_endpoints
  DROP CONSTRAINT IF EXISTS webhook_endpoints_integration_type_check;
ALTER TABLE public.webhook_endpoints
  ADD CONSTRAINT webhook_endpoints_integration_type_check
  CHECK (integration_type IN ('generic', 'n8n', 'nexodesk'));

-- The platform toggle provisions at most one managed NexoDesk endpoint per account.
CREATE UNIQUE INDEX IF NOT EXISTS webhook_endpoints_one_nexodesk_per_account
  ON public.webhook_endpoints (account_id) WHERE integration_type = 'nexodesk';

-- One row per signed reply request from NexoDesk: replay protection and audit trail.
CREATE TABLE IF NOT EXISTS public.nexodesk_reply_requests (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'sent', 'failed')),
  message_id text,
  error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS nexodesk_reply_requests_account_idx
  ON public.nexodesk_reply_requests (account_id, received_at DESC);
ALTER TABLE public.nexodesk_reply_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nexodesk_reply_requests FROM anon, authenticated;
GRANT ALL ON public.nexodesk_reply_requests TO service_role;
