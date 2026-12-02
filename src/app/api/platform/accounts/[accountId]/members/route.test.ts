import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requirePlatformOperator: vi.fn(),
  createClient: vi.fn(),
  checkRateLimit: vi.fn(),
  rpc: vi.fn(),
  createUser: vi.fn(),
  invite: vi.fn(),
  update: vi.fn(),
  insert: vi.fn(),
  eq: vi.fn(),
}))

vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/auth/account', () => ({ toErrorResponse: () => Response.json({ error: 'failed' }, { status: 500 }) }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitResponse: vi.fn(),
  RATE_LIMITS: { adminAction: {} },
}))

import { POST as createMember } from './route'
import { PATCH as updateMember } from './[memberId]/route'

const accountParams = { params: Promise.resolve({ accountId: 'account-a' }) }
const memberParams = { params: Promise.resolve({ accountId: 'account-a', memberId: 'member' }) }
const request = (body: object, method = 'POST') => new Request('https://example.invalid/', {
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://example.invalid')
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: 'operator' } })
  mocks.checkRateLimit.mockReturnValue({ success: true })
  mocks.rpc.mockImplementation((name: string) => Promise.resolve({
    data: name === 'begin_platform_identity_operation' ? 'operation' : null,
    error: null,
  }))
  mocks.invite.mockResolvedValue({ data: { user: { id: 'new-user' } }, error: null })
  mocks.createUser.mockResolvedValue({ data: { user: { id: 'new-user' } }, error: null })
  mocks.insert.mockResolvedValue({ error: null })
  mocks.update.mockReturnValue({ eq: mocks.eq })
  mocks.createClient.mockReturnValue({
    rpc: mocks.rpc,
    auth: { admin: { inviteUserByEmail: mocks.invite, createUser: mocks.createUser } },
    from: (table: string) => ({
      select: (_columns: string, options?: { head?: boolean }) => {
        const result = options?.head
          ? { count: 0, error: null }
          : { data: table === 'account_subscriptions' ? { seat_limit: 2, status: 'active', ends_at: null } : null, error: null }
        const query = {
          eq: (...args: unknown[]) => { mocks.eq(...args); return query },
          maybeSingle: async () => result,
          then: (resolve: (value: typeof result) => void) => Promise.resolve(result).then(resolve),
        }
        return query
      },
      insert: mocks.insert,
      update: mocks.update,
    }),
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('platform member identity guard', () => {
  const member = { full_name: 'Member', email: 'member@example.invalid', role: 'agent' }

  it('rejects member creation outside setup before contacting Auth', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501' } })
    const response = await createMember(request(member), accountParams)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ code: 'IDENTITY_SETUP_REQUIRED' })
    expect(mocks.invite).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('holds the guard through invitation and profile creation', async () => {
    const response = await createMember(request(member), accountParams)
    expect(response.status).toBe(201)
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'begin_platform_identity_operation', {
      p_account_id: 'account-a', p_actor_user_id: 'operator', p_operation: 'member_create',
    })
    expect(mocks.createUser).toHaveBeenCalledBefore(mocks.insert)
    expect(mocks.insert).toHaveBeenCalledBefore(mocks.invite)
    expect(mocks.rpc).toHaveBeenLastCalledWith('finish_platform_identity_operation', {
      p_operation_id: 'operation', p_actor_user_id: 'operator',
    })
    expect(mocks.invite.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[1])
  })

  it('does not send an invitation or leave a guard open for an existing user', async () => {
    mocks.createUser.mockResolvedValue({ data: { user: null }, error: { code: 'email_exists' } })
    const response = await createMember(request(member), accountParams)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 'PLATFORM_MEMBER_EMAIL_EXISTS' })
    expect(mocks.invite).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenCalledTimes(2)
  })

  it('keeps the guard open when the invitation result is uncertain', async () => {
    mocks.invite.mockRejectedValue(new Error('connection lost'))
    const response = await createMember(request(member), accountParams)
    expect(await response.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(mocks.insert).toHaveBeenCalledOnce()
  })

  it('does not invite if profile creation fails and keeps the guard open', async () => {
    mocks.insert.mockResolvedValue({ error: { code: 'network' } })
    const response = await createMember(request(member), accountParams)
    expect(await response.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
    expect(mocks.invite).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })

  it('keeps the guard open if Auth returns a different invited user', async () => {
    mocks.invite.mockResolvedValue({ data: { user: { id: 'other' } }, error: null })
    const response = await createMember(request(member), accountParams)
    expect(await response.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })

  it('keeps the guard open when Auth creation is uncertain', async () => {
    mocks.createUser.mockRejectedValue(new Error('connection lost'))
    const response = await createMember(request(member), accountParams)
    expect(await response.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
    expect(mocks.insert).not.toHaveBeenCalled()
    expect(mocks.invite).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })

  it('does not update a member belonging to a different account', async () => {
    const response = await updateMember(request({ is_active: false }, 'PATCH'), memberParams)
    expect(response.status).toBe(404)
    expect(mocks.eq).toHaveBeenCalledWith('account_id', 'account-a')
    expect(mocks.eq).toHaveBeenCalledWith('user_id', 'member')
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenCalledTimes(2)
  })

  it('does not create or update members when operator authentication fails', async () => {
    mocks.requirePlatformOperator.mockRejectedValue(new Error('forbidden'))
    await createMember(request(member), accountParams)
    await updateMember(request({ is_active: false }, 'PATCH'), memberParams)
    expect(mocks.createClient).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})
