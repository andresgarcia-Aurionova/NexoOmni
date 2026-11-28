import { describe, expect, it } from 'vitest'

import { isSubscriptionAccessActive } from './subscription-access'

const now = Date.parse('2026-11-28T12:00:00.000Z')

describe('isSubscriptionAccessActive', () => {
  it('requires an active or trial subscription', () => {
    expect(isSubscriptionAccessActive({ status: 'active', ends_at: null, grace_days: 0 }, now)).toBe(true)
    expect(isSubscriptionAccessActive({ status: 'trial', ends_at: null, grace_days: 0 }, now)).toBe(true)
    expect(isSubscriptionAccessActive({ status: 'suspended', ends_at: null, grace_days: 30 }, now)).toBe(false)
    expect(isSubscriptionAccessActive({ status: 'cancelled', ends_at: null, grace_days: 30 }, now)).toBe(false)
  })

  it('honors the configured grace period after expiry', () => {
    expect(isSubscriptionAccessActive({
      status: 'active',
      ends_at: '2026-11-27T12:00:00.000Z',
      grace_days: 2,
    }, now)).toBe(true)
    expect(isSubscriptionAccessActive({
      status: 'active',
      ends_at: '2026-11-26T12:00:00.000Z',
      grace_days: 2,
    }, now)).toBe(false)
  })
})
