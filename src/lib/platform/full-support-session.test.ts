import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requirePlatformOperator: vi.fn(),
  supportAdminClient: vi.fn(),
  rpc: vi.fn(),
  maybeSingle: vi.fn(),
}))
vi.mock('@/lib/auth/account', () => ({
  ForbiddenError: class ForbiddenError extends Error {},
}))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/platform/support-session', () => ({ supportAdminClient: mocks.supportAdminClient }))

import { requireFullSupportSession } from './full-support-session'

const accountId = 'ccca9ce6-6b13-4f4d-8a55-6b64464b3cee'
const sessionId = '91a83be8-d327-41f3-916a-3b4b1b5b6b61'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: 'real-operator' } })
  mocks.supportAdminClient.mockReturnValue({ rpc: mocks.rpc })
  mocks.rpc.mockReturnValue({ maybeSingle: mocks.maybeSingle })
  mocks.maybeSingle.mockResolvedValue({
    data: { id: sessionId, account_id: accountId, expires_at: '2099-01-01T00:00:00Z', reason: 'Support' },
    error: null,
  })
})

describe('full support session guard', () => {
  it('checks operator identity and binds the database validation to account and session', async () => {
    const context = await requireFullSupportSession(accountId, sessionId)
    expect(context.operator.user.id).toBe('real-operator')
    expect(context.session.account_id).toBe(accountId)
    expect(mocks.rpc).toHaveBeenCalledWith('get_full_support_session', {
      p_session_id: sessionId, p_account_id: accountId, p_operator_user_id: 'real-operator',
    })
  })

  it('does not access the database when platform access was removed', async () => {
    mocks.requirePlatformOperator.mockRejectedValue(new Error('forbidden'))
    await expect(requireFullSupportSession(accountId, sessionId)).rejects.toThrow('forbidden')
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
  })

  it('fails closed for missing or revoked sessions', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null })
    await expect(requireFullSupportSession(accountId, sessionId)).rejects.toThrow('SUPPORT_AUTHORIZATION_REQUIRED')
  })

  it('surfaces database errors', async () => {
    const error = new Error('database unavailable')
    mocks.maybeSingle.mockResolvedValue({ data: null, error })
    await expect(requireFullSupportSession(accountId, sessionId)).rejects.toBe(error)
  })
})
