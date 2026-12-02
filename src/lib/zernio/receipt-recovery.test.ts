import { describe, expect, it } from 'vitest'

import { MAX_RECEIPT_RECOVERIES, parseRecoveryDetail, recoveryDetail, staleReceiptAction } from './receipt-recovery'

const now = Date.parse('2026-12-02T00:30:00Z')
const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString()

describe('Zernio interrupted receipt recovery', () => {
  it('leaves receipts that may still be running alone', () => {
    expect(staleReceiptAction({ receivedAt: minutesAgo(1), detail: null, now })).toBe('wait')
    expect(staleReceiptAction({ receivedAt: minutesAgo(10), detail: recoveryDetail(1, minutesAgo(1)), now })).toBe('wait')
  })

  it('retries an abandoned receipt inside the recovery window', () => {
    expect(staleReceiptAction({ receivedAt: minutesAgo(5), detail: null, now })).toBe('retry')
    expect(staleReceiptAction({ receivedAt: minutesAgo(10), detail: recoveryDetail(1, minutesAgo(4)), now })).toBe('retry')
  })

  it('expires receipts that are too old or already retried too often', () => {
    expect(staleReceiptAction({ receivedAt: minutesAgo(45), detail: null, now })).toBe('expire')
    expect(staleReceiptAction({
      receivedAt: minutesAgo(20),
      detail: recoveryDetail(MAX_RECEIPT_RECOVERIES, minutesAgo(5)),
      now,
    })).toBe('expire')
  })

  it('round-trips the attempt marker and ignores ordinary details', () => {
    expect(parseRecoveryDetail(recoveryDetail(2, '2026-12-02T00:20:00.000Z'))).toEqual({ attempt: 2, claimedAt: '2026-12-02T00:20:00.000Z' })
    expect(parseRecoveryDetail('Mensaje del canal conectado agregado.')).toEqual({ attempt: 0, claimedAt: null })
  })
})
