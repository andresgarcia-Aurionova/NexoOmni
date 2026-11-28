import { decrypt } from '@/lib/whatsapp/encryption'
import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'

export type MetaWebhookAuthConnector = {
  id: string
  external_channel_id: string
  meta_app_secret: string | null
}

export function authenticateMetaWebhookConnectors<T extends MetaWebhookAuthConnector>(
  rawBody: string,
  signature: string | null,
  connectors: T[],
) {
  const authenticated: T[] = []
  const rejected: T[] = []

  for (const connector of connectors) {
    try {
      if (connector.meta_app_secret
        && verifyMetaWebhookSignature(rawBody, signature, decrypt(connector.meta_app_secret))) {
        authenticated.push(connector)
        continue
      }
    } catch {
      // A corrupt encrypted secret fails authentication like a missing secret.
    }
    rejected.push(connector)
  }

  return { authenticated, rejected }
}
