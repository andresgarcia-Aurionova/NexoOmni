import crypto from 'node:crypto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { isZernioWebhookVerificationConfigured, verifyZernioSignature } from './server'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Zernio webhook signature verification', () => {
  it('fails closed when the webhook secret is not configured', () => {
    vi.stubEnv('ZERNIO_WEBHOOK_SECRET', '')

    expect(isZernioWebhookVerificationConfigured()).toBe(false)
    expect(verifyZernioSignature('payload', null)).toBe(false)
  })

  it('accepts a valid configured signature and rejects an invalid one', () => {
    vi.stubEnv('ZERNIO_WEBHOOK_SECRET', 'webhook-secret')
    const signature = crypto.createHmac('sha256', 'webhook-secret').update('payload').digest('hex')

    expect(isZernioWebhookVerificationConfigured()).toBe(true)
    expect(verifyZernioSignature('payload', signature)).toBe(true)
    expect(verifyZernioSignature('payload', 'invalid')).toBe(false)
  })
})
