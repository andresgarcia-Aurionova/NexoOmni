import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requirePlatformOperator: vi.fn(),
  createClient: vi.fn(),
  createUser: vi.fn(),
  inviteUserByEmail: vi.fn(),
  deleteUser: vi.fn(),
  rpc: vi.fn(),
}))
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/auth/account', () => ({
  ForbiddenError: class ForbiddenError extends Error {},
  toErrorResponse: () => Response.json({ error: 'failed' }, { status: 500 }),
}))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: vi.fn(),
  RATE_LIMITS: { adminAction: {} },
}))

import { POST } from './route'

const body = { account_name: 'Tenant', owner_name: 'Owner', owner_email: 'owner@example.invalid', plan_code: 'basic', seat_limit: 2, access_days: 0 }
const request = () => new Request('https://example.invalid/', { method: 'POST', body: JSON.stringify(body) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://example.invalid')
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: 'operator' } })
  mocks.createUser.mockResolvedValue({ data: { user: { id: 'owner' } }, error: null })
  mocks.inviteUserByEmail.mockResolvedValue({ data: { user: { id: 'owner' } }, error: null })
  mocks.rpc.mockImplementation((name: string) => Promise.resolve({
    data: name === 'provision_platform_account' ? { account_id: 'account', operation_id: 'operation' } : null,
    error: null,
  }))
  mocks.createClient.mockReturnValue({
    rpc: mocks.rpc,
    auth: { admin: { createUser: mocks.createUser, inviteUserByEmail: mocks.inviteUserByEmail, deleteUser: mocks.deleteUser } },
  })
})
afterEach(() => vi.unstubAllEnvs())

describe('platform account provisioning', () => {
  it('creates a new user and finishes the guard only after provisioning and invitation', async () => {
    const response = await POST(request())
    expect(response.status).toBe(201)
    expect(mocks.createUser).toHaveBeenCalledBefore(mocks.rpc)
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'provision_platform_account', expect.objectContaining({
      p_actor_user_id: 'operator', p_owner_user_id: 'owner', p_owner_email: body.owner_email,
    }))
    expect(mocks.rpc.mock.invocationCallOrder[0]).toBeLessThan(mocks.inviteUserByEmail.mock.invocationCallOrder[0])
    expect(mocks.inviteUserByEmail.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[1])
    expect(mocks.rpc).toHaveBeenLastCalledWith('finish_platform_identity_operation', {
      p_operation_id: 'operation', p_actor_user_id: 'operator',
    })
  })

  it('does not invite or delete an existing Auth user', async () => {
    mocks.createUser.mockResolvedValue({ data: { user: null }, error: { code: 'email_exists' } })
    const response = await POST(request())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 'PLATFORM_OWNER_EMAIL_EXISTS' })
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled()
    expect(mocks.deleteUser).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not invite or delete the owner when the database outcome is uncertain', async () => {
    mocks.rpc.mockRejectedValueOnce(new Error('connection lost'))
    const response = await POST(request())
    expect(await response.json()).toEqual({ code: 'PLATFORM_ACCOUNT_REVIEW_REQUIRED' })
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled()
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('leaves the guard open when the invitation returns another user', async () => {
    mocks.inviteUserByEmail.mockResolvedValue({ data: { user: { id: 'other' } }, error: null })
    const response = await POST(request())
    expect(await response.json()).toEqual({ code: 'PLATFORM_ACCOUNT_REVIEW_REQUIRED' })
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('reports uncertainty if finishing the guard fails', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { account_id: 'account', operation_id: 'operation' }, error: null })
      .mockResolvedValueOnce({ error: { code: 'network' } })
    const response = await POST(request())
    expect(await response.json()).toEqual({ code: 'PLATFORM_ACCOUNT_REVIEW_REQUIRED' })
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('never accesses Auth if operator authentication fails', async () => {
    mocks.requirePlatformOperator.mockRejectedValue(new Error('forbidden'))
    await POST(request())
    expect(mocks.createClient).not.toHaveBeenCalled()
  })
})
