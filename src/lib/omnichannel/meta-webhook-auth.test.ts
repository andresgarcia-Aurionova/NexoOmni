import crypto from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (value: string) => value,
}))

const { authenticateMetaWebhookConnectors } = await import('./meta-webhook-auth')

function signature(rawBody: string, secret: string) {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`
}

describe('authenticateMetaWebhookConnectors', () => {
  const rawBody = '{"object":"page","entry":[{"id":"page-a"},{"id":"page-b"}]}'

  it('authenticates every connector when all share the signing secret', () => {
    const connectors = [
      { id: 'a', external_channel_id: 'page-a', meta_app_secret: 'shared-secret' },
      { id: 'b', external_channel_id: 'page-b', meta_app_secret: 'shared-secret' },
    ]

    const result = authenticateMetaWebhookConnectors(rawBody, signature(rawBody, 'shared-secret'), connectors)

    expect(result.authenticated).toEqual(connectors)
    expect(result.rejected).toEqual([])
  })

  it('rejects the connector whose secret did not sign a mixed payload', () => {
    const connectors = [
      { id: 'a', external_channel_id: 'page-a', meta_app_secret: 'secret-a' },
      { id: 'b', external_channel_id: 'page-b', meta_app_secret: 'secret-b' },
    ]

    const result = authenticateMetaWebhookConnectors(rawBody, signature(rawBody, 'secret-a'), connectors)

    expect(result.authenticated).toEqual([connectors[0]])
    expect(result.rejected).toEqual([connectors[1]])
  })

  it('rejects a connector with a missing secret', () => {
    const connector = { id: 'a', external_channel_id: 'page-a', meta_app_secret: null }

    const result = authenticateMetaWebhookConnectors(rawBody, signature(rawBody, 'secret-a'), [connector])

    expect(result.authenticated).toEqual([])
    expect(result.rejected).toEqual([connector])
  })
})
