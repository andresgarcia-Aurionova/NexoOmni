import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSupportViewGuard } from './support-view-guard'

afterEach(() => vi.useRealTimers())

describe('support view guard', () => {
  it('discards pending responses after close, lifecycle change, or a newer request', () => {
    const guard = createSupportViewGuard()
    const old = guard.begin()
    guard.invalidate()
    expect(guard.isCurrent(old)).toBe(false)
    const first = guard.begin()
    const second = guard.begin()
    expect(guard.isCurrent(first)).toBe(false)
    expect(guard.isCurrent(second)).toBe(true)
  })

  it('rejects expired or invalid sessions even when a response arrives late', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-08T12:00:00Z'))
    const guard = createSupportViewGuard()
    const token = guard.begin()
    expect(guard.isCurrent(token, '2026-11-08T12:01:00Z')).toBe(true)
    expect(guard.isCurrent(token, 'invalid')).toBe(false)
    vi.setSystemTime(new Date('2026-11-08T12:01:00Z'))
    expect(guard.isCurrent(token, '2026-11-08T12:01:00Z')).toBe(false)
  })
})
