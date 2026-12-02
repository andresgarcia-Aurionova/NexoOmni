import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  toErrorResponse: vi.fn(),
  supportAdminClient: vi.fn(),
  checkRateLimit: vi.fn(),
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  inviteUserByEmail: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
}))
vi.mock('@/lib/auth/account', () => ({ requireRole: mocks.requireRole, toErrorResponse: mocks.toErrorResponse }))
vi.mock('@/lib/platform/support-session', () => ({ supportAdminClient: mocks.supportAdminClient }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitResponse: () => Response.json({ code: 'RATE_LIMITED' }, { status: 429 }),
  RATE_LIMITS: { adminAction: {} },
}))

import { POST } from './route'

const member = { full_name: 'New Person', email: 'person@example.invalid', role: 'agent' }
const request = (body: unknown) => new Request('http://localhost/', { method: 'POST', body: JSON.stringify(body) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://example.invalid')
  mocks.requireRole.mockResolvedValue({ userId: 'owner', accountId: 'account' })
  mocks.checkRateLimit.mockReturnValue({ success: true })
  mocks.toErrorResponse.mockReturnValue(Response.json({ error: 'failed' }, { status: 500 }))
  mocks.from.mockImplementation((table: string) => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({
      data: table === 'accounts' ? { owner_user_id: 'owner' } : { state: 'delivered' }, error: null,
    }) }) }),
  }))
  mocks.supportAdminClient.mockReturnValue({
    from: mocks.from, rpc: mocks.rpc,
    auth: { admin: { createUser: mocks.createUser, deleteUser: mocks.deleteUser, inviteUserByEmail: mocks.inviteUserByEmail } },
  })
  mocks.createUser.mockResolvedValue({ data: { user: { id: 'new-user' } }, error: null })
  mocks.rpc.mockResolvedValue({ error: null })
  mocks.deleteUser.mockResolvedValue({ error: null })
  mocks.inviteUserByEmail.mockResolvedValue({ data: { user: { id: 'new-user' } }, error: null })
})

describe('owner member provisioning', () => {
  it('creates a new Auth user, provisions atomically and sends an invitation', async () => {
    const response = await POST(request(member))
    expect(response.status).toBe(201)
    expect(mocks.requireRole).toHaveBeenCalledWith('owner')
    expect(mocks.createUser).toHaveBeenCalledBefore(mocks.rpc)
    expect(mocks.rpc).toHaveBeenCalledBefore(mocks.inviteUserByEmail)
    expect(mocks.rpc).toHaveBeenCalledWith('provision_owner_member', {
      p_account_id: 'account', p_actor_user_id: 'owner', p_member_user_id: 'new-user',
      p_full_name: 'New Person', p_email: member.email, p_role: 'agent',
    })
  })

  it('does not access Auth when role validation fails', async () => {
    mocks.requireRole.mockRejectedValue(new Error('forbidden'))
    await POST(request(member))
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
  })

  it('rejects attempts to set an owner or extra fields', async () => {
    expect((await POST(request({ ...member, role: 'owner' }))).status).toBe(400)
    expect((await POST(request({ ...member, account_id: 'other' }))).status).toBe(400)
    expect(mocks.createUser).not.toHaveBeenCalled()
  })

  it('does not create Auth users before delivery or for a different owner', async () => {
    mocks.from.mockImplementation((table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({
        data: table === 'accounts' ? { owner_user_id: 'other' } : { state: 'setup' }, error: null,
      }) }) }),
    }))
    expect((await POST(request(member))).status).toBe(403)
    expect(mocks.createUser).not.toHaveBeenCalled()
  })

  it('never deletes an existing user when Auth refuses a duplicate email', async () => {
    mocks.createUser.mockResolvedValue({ data: { user: null }, error: { code: 'email_exists' } })
    expect((await POST(request(member))).status).toBe(409)
    expect(mocks.deleteUser).not.toHaveBeenCalled()
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled()
  })

  it('cleans up a newly created Auth user after a definite seat rejection', async () => {
    mocks.rpc.mockResolvedValue({ error: { code: '22023' } })
    const response = await POST(request(member))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 'PROVISION_REJECTED' })
    expect(mocks.deleteUser).toHaveBeenCalledWith('new-user')
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled()
  })

  it('preserves the user if the database result is uncertain', async () => {
    mocks.rpc.mockResolvedValue({ error: { code: 'NETWORK_FAILURE' } })
    const response = await POST(request(member))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ code: 'PROVISION_UNCERTAIN' })
    expect(mocks.deleteUser).not.toHaveBeenCalled()
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled()
  })

  it('reports an invitation failure without deleting the created member', async () => {
    mocks.inviteUserByEmail.mockResolvedValue({ data: { user: null }, error: { code: 'smtp_error' } })
    const response = await POST(request(member))
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ code: 'INVITATION_UNCERTAIN' })
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('reports a thrown Auth creation error as uncertain without retrying or cleanup', async () => {
    mocks.createUser.mockRejectedValue(new Error('connection lost'))
    const response = await POST(request(member))
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ code: 'CREATE_UNCERTAIN' })
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('reports a missing Auth user as an uncertain creation', async () => {
    mocks.createUser.mockResolvedValue({ data: { user: null }, error: null })
    const response = await POST(request(member))
    expect(await response.json()).toEqual({ code: 'CREATE_UNCERTAIN' })
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('retains the Auth user when provisioning throws', async () => {
    mocks.rpc.mockRejectedValue(new Error('connection lost'))
    const response = await POST(request(member))
    expect(await response.json()).toEqual({ code: 'PROVISION_UNCERTAIN' })
    expect(mocks.deleteUser).not.toHaveBeenCalled()
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled()
  })

  it('reports uncertain cleanup rather than a definite rejection when deletion throws', async () => {
    mocks.rpc.mockResolvedValue({ error: { code: '22023' } })
    mocks.deleteUser.mockRejectedValue(new Error('connection lost'))
    const response = await POST(request(member))
    expect(await response.json()).toEqual({ code: 'PROVISION_UNCERTAIN' })
    expect(mocks.inviteUserByEmail).not.toHaveBeenCalled()
  })

  it('reports a thrown invitation error without deleting the member', async () => {
    mocks.inviteUserByEmail.mockRejectedValue(new Error('connection lost'))
    const response = await POST(request(member))
    expect(await response.json()).toEqual({ code: 'INVITATION_UNCERTAIN' })
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })
})
