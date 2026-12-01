-- Solo lectura. Cuentas con canales ya conectados a las que les falta el permiso channel_* (migración 209).
WITH existing_channels(account_id, feature) AS (
  SELECT account_id, 'channel_whatsapp' FROM public.whatsapp_config WHERE account_id IS NOT NULL
  UNION
  SELECT account_id, CASE provider
      WHEN 'zernio_whatsapp' THEN 'channel_whatsapp'
      WHEN 'facebook' THEN 'channel_facebook'        WHEN 'zernio_facebook' THEN 'channel_facebook'
      WHEN 'instagram' THEN 'channel_instagram'      WHEN 'zernio_instagram' THEN 'channel_instagram'
      WHEN 'zernio_googlebusiness' THEN 'channel_googlebusiness'
      WHEN 'zernio_google' THEN 'channel_google'     WHEN 'zernio_imap' THEN 'channel_email'
      WHEN 'zernio_tiktok' THEN 'channel_tiktok'     WHEN 'zernio_twitter' THEN 'channel_twitter'
      WHEN 'zernio_threads' THEN 'channel_threads'   WHEN 'zernio_telegram' THEN 'channel_telegram'
      WHEN 'zernio_hubspot' THEN 'channel_hubspot'   WHEN 'zernio_salesforce' THEN 'channel_salesforce'
    END
  FROM public.omnichannel_connectors
)
SELECT
  count(*) FILTER (WHERE s.feature_overrides ->> e.feature = 'true') AS canales_con_permiso,
  count(*) FILTER (WHERE COALESCE(s.feature_overrides ->> e.feature, '') <> 'true') AS canales_sin_permiso,
  count(DISTINCT e.account_id) FILTER (WHERE COALESCE(s.feature_overrides ->> e.feature, '') <> 'true') AS cuentas_afectadas,
  count(*) FILTER (WHERE s.account_id IS NULL) AS sin_suscripcion
FROM existing_channels e
LEFT JOIN public.account_subscriptions s ON s.account_id = e.account_id
WHERE e.feature IS NOT NULL;
