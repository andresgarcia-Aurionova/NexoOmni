import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requirePlatformOperator: vi.fn(),
  createClient: vi.fn(),
  rpc: vi.fn(),
  getUserById: vi.fn(),
  inviteUserByEmail: vi.fn(),
  eq: vi.fn(),
  profile: { email: 'person@example.invalid', full_name: 'Person' },
}))

vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/auth/account', () => ({ toErrorResponse: () => Response.json({ error: 'failed' }, { status: 500 }) }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: vi.fn(),
  RATE_LIMITS: { adminAction: {} },
}))

import { POST as inviteOwner } from './route'
import { POST as inviteMember } from '../members/[memberId]/route'

const request = () => new Request('https://example.invalid/', { method: 'POST' })
const routes = [
  { name: 'owner', call: () => inviteOwner(request(), { params: Promise.resolve({ accountId: 'account-a' }) }) },
  { name: 'member', call: () => inviteMember(request(), { params: Promise.resolve({ accountId: 'account-a', memberId: 'person' }) }) },
]

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://example.invalid')
  mocks.profile.email = 'person@example.invalid'
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: 'operator' } })
  mocks.rpc.mockImplementation((name: string) => Promise.resolve({
    data: name === 'begin_platform_identity_operation' ? 'operation' : null,
    error: null,
  }))
  mocks.getUserById.mockResolvedValue({ data: { user: { id: 'person', email: 'PERSON@example.invalid', email_confirmed_at: null } }, error: null })
  mocks.inviteUserByEmail.mockResolvedValue({ data: { user: { id: 'person' } }, error: null })
  mocks.createClient.mockReturnValue({
    rpc: mocks.rpc,
    auth: { admin: { getUserById: mocks.getUserById, inviteUserByEmail: mocks.inviteUserByEmail } },
    from: (table: string) => ({
      select: () => {
        const query = {
          eq: (...args: unknown[]) => { mocks.eq(...args); return query },
          maybeSingle: async () => ({ data: table === 'accounts' ? { owner_user_id: 'person' } : mocks.profile, error: null }),
        }
        return query
      },
    }),
  })
})

afterEach(() => vi.unstubAllEnvs())

describe.each(routes)('$name invitation identity checks', ({ call }) => {
  it('resends only for a matching profile and Auth user', async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(mocks.eq).toHaveBeenCalledWith('account_id', 'account-a')
    expect(mocks.getUserById).toHaveBeenCalledWith('person')
    expect(mocks.inviteUserByEmail).toHaveBeenCalledOnce()
    expect(mocks.rpc).toHaveBeenCalledTimes(2)
  })

  it('does not send if the profile email differs from Auth', async () => {
    mocks.profile.email = 'different@example.invalid'
    const response = await call()
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 'IDENTITY_EMAIL_MISMATCH' })
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenCalledTimes(2)
  })

  it('retains the guard if Auth returns a different user', async () => {
    mocks.inviteUserByEmail.mockResolvedValue({ data: { user: { id: 'different' } }, error: null })
    const response = await call()
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })

  it('does not resend after the user has activated', async () => {
    mocks.getUserById.mockResolvedValue({ data: { user: { id: 'person', email: mocks.profile.email, email_confirmed_at: '2026-01-01' } }, error: null })
    expect((await call()).status).toBe(409)
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled()
    expect(mocks.rpc).toHaveBeenCalledTimes(2)
  })
})
