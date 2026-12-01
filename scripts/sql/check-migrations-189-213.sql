-- Solo lectura. Indica qué migraciones de main (189–213) ya están en esta base.
-- Pegar completo en el SQL Editor de Supabase. No modifica nada.
WITH checks(migration, applied) AS (
  VALUES
  ('189_flow_contact_note_capture',            to_regclass('public.flow_contact_note_receipts') IS NOT NULL),
  ('190_connected_whatsapp_business_hours',    to_regclass('public.connected_whatsapp_business_hours') IS NOT NULL),
  ('192_reservation_alert_settings',           to_regclass('public.reservation_alert_settings') IS NOT NULL),
  ('192_voice_receptionist',                   to_regclass('public.voice_receptionist_configs') IS NOT NULL),
  ('193_fix_reservation_alert_template',       EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reservation_alert_settings_template_name_check' AND pg_get_constraintdef(oid) LIKE '%512%')),
  ('193_voice_receptionist_turn_transcription',EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'voice_receptionist_configs' AND column_name = 'transcription_mode')),
  ('194_reservation_confirmation_jobs',        to_regclass('public.reservation_confirmation_jobs') IS NOT NULL),
  ('195_reservation_whatsapp_preference',      to_regprocedure('public.refresh_reservation_whatsapp_preference_job()') IS NOT NULL
                                               OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'refresh_reservation_whatsapp_preference_job')),
  ('196_reservation_reply_recipient',          EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accept_voice_reservation_recipient_response')),
  ('197_reservation_call_identity',            to_regclass('public.reservation_call_identity_idx') IS NOT NULL),
  ('200_flow_appointment_nodes',               EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'flow_nodes_node_type_check' AND pg_get_constraintdef(oid) LIKE '%book_appointment%')),
  ('201_confirmation_conversation_guard',      EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'lock_flow_confirmation_conversation')),
  ('202_whatsapp_lines_and_flow_runs',         to_regclass('public.idx_conversations_contact_whatsapp_line') IS NOT NULL),
  ('203_ai_reply_connector_scope',             EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ai_configs' AND column_name = 'auto_reply_connector_id')),
  ('204_flow_appointment_receipts',            EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'prepare_guarded_appointment_offer')),
  ('205_flow_ai_turn_claims',                  to_regclass('public.flow_ai_turns') IS NOT NULL),
  ('206_ai_pdf_invoice_validation',            EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'queue_ai_media_analysis_from_message' AND pg_get_functiondef(oid) ILIKE '%pdf%')),
  ('207_more_zernio_integrations',             EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'omnichannel_connectors_provider_check' AND pg_get_constraintdef(oid) LIKE '%zernio_imap%')),
  ('208_critical_case_alerts',                 to_regclass('public.critical_case_settings') IS NOT NULL),
  ('209_channel_addon_entitlements',           NULL::boolean),
  ('210_alert_template_name_checks',           EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'critical_case_settings_template_name_check' AND pg_get_constraintdef(oid) LIKE '%512%')),
  ('211_zernio_google_calendar_sync',          to_regclass('public.appointments_zernio_calendar_event_unique') IS NOT NULL),
  ('212_hide_connected_contact_identifiers',   NOT EXISTS (SELECT 1 FROM public.contacts WHERE phone LIKE 'zernio:%')),
  ('213_voice_receptionist_yeastar_transfer',  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'voice_receptionist_configs' AND column_name = 'transfer_method')),
  ('198_nexodesk_access',                      to_regclass('public.account_nexodesk_access') IS NOT NULL)
)
SELECT migration,
       CASE applied WHEN true THEN 'aplicada' WHEN false THEN 'FALTA' ELSE 'solo datos (no verificable)' END AS estado
FROM checks
ORDER BY migration;
