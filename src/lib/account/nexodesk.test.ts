import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getCurrentAccount: vi.fn(), from: vi.fn() }))
vi.mock('@/lib/auth/account', async (original) => {
  const actual = await original<typeof import('@/lib/auth/account')>()
  return { ...actual, getCurrentAccount: mocks.getCurrentAccount }
})
import { getNexodeskAccess, requireNexodeskAccess } from './nexodesk'

const state = {
  active: true, enabled: true as boolean | null, status: 'active', error: false,
}
beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(state, { active: true, enabled: true, status: 'active', error: false })
  mocks.from.mockImplementation((table: string) => {
    const query = {
      select: () => query, eq: vi.fn(() => query),
      maybeSingle: async () => ({
        data: table === 'profiles' ? { is_active: state.active }
          : table === 'account_subscriptions' ? { status: state.status, ends_at: null, grace_days: 0 }
          : state.enabled === null ? null : { enabled: state.enabled },
        error: state.error ? new Error('database_unavailable') : null,
      }),
    }
    return query
  })
  mocks.getCurrentAccount.mockResolvedValue({
    accountId: 'account-a', userId: 'user-a', role: 'owner', supabase: { from: mocks.from },
  })
})

describe('NexoDesk access is explicitly enabled, active and rechecked', () => {
  it('allows the enabled account and immediately denies its next request after disabling', async () => {
    expect((await requireNexodeskAccess()).enabled).toBe(true)
    state.enabled = false
    await expect(requireNexodeskAccess()).rejects.toThrow('not enabled')
  })
  it.each([
    { enabled: null }, { enabled: false }, { active: false }, { status: 'suspended' }, { status: 'cancelled' },
  ])('denies access for %j, even for an account owner', async (change) => {
    Object.assign(state, change)
    expect((await getNexodeskAccess()).enabled).toBe(false)
    await expect(requireNexodeskAccess()).rejects.toThrow()
  })
  it('does not turn a database failure into enabled access', async () => {
    state.error = true
    await expect(requireNexodeskAccess()).rejects.toThrow('database_unavailable')
  })
})
