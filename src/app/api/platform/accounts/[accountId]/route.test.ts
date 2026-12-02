import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requirePlatformOperator: vi.fn(),
  createClient: vi.fn(),
  checkRateLimit: vi.fn(),
  rpc: vi.fn(),
  update: vi.fn(),
  updateUserById: vi.fn(),
  insert: vi.fn(),
}))

vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/auth/account', () => ({ toErrorResponse: () => Response.json({ error: 'failed' }, { status: 500 }) }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitResponse: vi.fn(),
  RATE_LIMITS: { adminAction: {} },
}))

import { PATCH } from './route'

function request(body: Record<string, unknown>) {
  return new Request('https://example.invalid/', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account_name: 'Account', plan_code: 'basic', seat_limit: 1, status: 'active', ...body }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key')
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: 'operator' } })
  mocks.checkRateLimit.mockReturnValue({ success: true })
  mocks.rpc.mockImplementation((name: string) => Promise.resolve({ data: name === 'begin_platform_identity_operation' ? 'operation' : null, error: null }))
  mocks.update.mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) })
  mocks.insert.mockResolvedValue({ error: null })
  mocks.createClient.mockReturnValue({
    rpc: mocks.rpc,
    auth: { admin: { updateUserById: mocks.updateUserById } },
    from: (table: string) => ({
      select: (_columns: string, options?: { head?: boolean }) => {
        const result = options?.head
          ? { count: 2, error: null }
          : { data: table === 'accounts' ? { owner_user_id: 'owner' } : table === 'profiles' ? { email: 'old@example.invalid' } : {}, error: null }
        const query = {
          eq: () => query,
          maybeSingle: async () => result,
          then: (resolve: (value: typeof result) => void) => Promise.resolve(result).then(resolve),
        }
        return query
      },
      update: mocks.update,
      insert: mocks.insert,
    }),
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('platform account identity guard', () => {
  it('rejects an invalid seat reduction before changing the owner and closes the guard', async () => {
    const response = await PATCH(request({ owner_email: 'new@example.invalid' }), {
      params: Promise.resolve({ accountId: 'account' }),
    })
    expect(response.status).toBe(400)
    expect(mocks.updateUserById).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenCalledWith('finish_platform_identity_operation', {
      p_operation_id: 'operation', p_actor_user_id: 'operator',
    })
  })

  it('does not open an identity guard for commercial-only edits', async () => {
    const response = await PATCH(request({}), { params: Promise.resolve({ accountId: 'account' }) })
    expect(response.status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not access account data when operator authentication fails', async () => {
    mocks.requirePlatformOperator.mockRejectedValue(new Error('forbidden'))
    await PATCH(request({ owner_email: 'new@example.invalid' }), { params: Promise.resolve({ accountId: 'account' }) })
    expect(mocks.createClient).not.toHaveBeenCalled()
  })
})
