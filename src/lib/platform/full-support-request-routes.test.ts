import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  readiness: { FULL_TENANT_ACCESS_READY: false },
  requirePlatformOperator: vi.fn(),
  requireRole: vi.fn(),
  supportAdminClient: vi.fn(),
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
  toErrorResponse: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  order: vi.fn(),
  maybeSingle: vi.fn(),
  rpc: vi.fn(),
}))
vi.mock('@/lib/platform/full-support-readiness', () => mocks.readiness)
vi.mock('@/lib/auth/account', () => ({
  requireRole: mocks.requireRole,
  toErrorResponse: mocks.toErrorResponse,
}))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/platform/support-session', () => ({ supportAdminClient: mocks.supportAdminClient }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitResponse: mocks.rateLimitResponse,
  RATE_LIMITS: { adminAction: {} },
}))

import { GET as platformGet, POST as platformPost } from '@/app/api/platform/accounts/[accountId]/full-support-requests/route'
import { GET as accountGet } from '@/app/api/account/full-support-requests/route'
import { POST as accountPost } from '@/app/api/account/full-support-requests/[requestId]/route'

const accountId = 'ccca9ce6-6b13-4f4d-8a55-6b64464b3cee'
const requestId = '356473e2-c8c1-4adf-829f-778d9e3a8b12'
const operatorId = '91a83be8-d327-41f3-916a-3b4b1b5b6b61'
const platformParams = { params: Promise.resolve({ accountId }) }
const accountParams = { params: Promise.resolve({ requestId }) }
const post = (body: unknown) => new Request('https://example.invalid/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readiness.FULL_TENANT_ACCESS_READY = false
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: operatorId } })
  mocks.requireRole.mockResolvedValue({ userId: 'admin', accountId, supabase: { from: mocks.from, rpc: mocks.rpc } })
  mocks.supportAdminClient.mockReturnValue({ from: mocks.from, rpc: mocks.rpc })
  mocks.checkRateLimit.mockReturnValue({ success: true })
  mocks.rateLimitResponse.mockReturnValue(Response.json({ error: 'rate limited' }, { status: 429 }))
  mocks.toErrorResponse.mockReturnValue(Response.json({ error: 'failed' }, { status: 500 }))
  mocks.from.mockReturnValue({ select: mocks.select })
  mocks.select.mockReturnValue({ eq: mocks.eq })
  mocks.eq.mockReturnValue({ eq: mocks.eq, order: mocks.order, maybeSingle: mocks.maybeSingle })
  mocks.order.mockResolvedValue({ data: [], error: null })
  mocks.maybeSingle.mockResolvedValue({ data: { id: requestId }, error: null })
  mocks.rpc.mockResolvedValue({ data: requestId, error: null })
})

describe('full support requests', () => {
  it('does not expose creation or approval while tenant access is unfinished', async () => {
    expect((await platformGet(new Request('https://example.invalid'), platformParams)).status).toBe(503)
    expect((await platformPost(post({ reason: 'Configure account' }), platformParams)).status).toBe(503)
    expect((await accountPost(post({ action: 'approve', expires_at: '2099-01-01T00:00:00Z' }), accountParams)).status).toBe(503)
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('keeps listing and revocation available if access is disabled', async () => {
    expect((await accountGet()).status).toBe(200)
    expect((await accountPost(post({ action: 'revoke' }), accountParams)).status).toBe(200)
    expect(mocks.eq).toHaveBeenCalledWith('access_scope', 'full')
    expect(mocks.rpc).toHaveBeenCalledWith('revoke_tenant_support_request', { p_request_id: requestId })
  })

  it('creates only full requests for the authenticated operator when ready', async () => {
    mocks.readiness.FULL_TENANT_ACCESS_READY = true
    const response = await platformPost(post({ reason: '  Configure channels  ' }), platformParams)
    expect(response.status).toBe(201)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.rpc).toHaveBeenCalledWith('create_full_support_request', {
      p_account_id: accountId, p_operator_user_id: operatorId, p_reason: 'Configure channels',
    })
  })

  it('rejects forged identities, bad accounts, and invalid reasons before writing', async () => {
    mocks.readiness.FULL_TENANT_ACCESS_READY = true
    expect((await platformPost(post({ reason: 'Configure', operator_user_id: 'other' }), platformParams)).status).toBe(400)
    expect((await platformPost(post({ reason: 'x' }), platformParams)).status).toBe(400)
    expect((await platformPost(post({ reason: 'Configure' }), { params: Promise.resolve({ accountId: 'bad' }) })).status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('lists only full requests for the authenticated operator and account', async () => {
    mocks.readiness.FULL_TENANT_ACCESS_READY = true
    expect((await platformGet(new Request('https://example.invalid'), platformParams)).status).toBe(200)
    expect(mocks.eq).toHaveBeenCalledWith('account_id', accountId)
    expect(mocks.eq).toHaveBeenCalledWith('operator_user_id', operatorId)
    expect(mocks.eq).toHaveBeenCalledWith('access_scope', 'full')
  })

  it('lists full requests for the current account and resolves real operator identity', async () => {
    mocks.order.mockResolvedValue({ data: [{ id: requestId, operator_user_id: operatorId }], error: null })
    mocks.rpc.mockResolvedValue({ data: [{ user_id: operatorId, full_name: 'Operator', email: 'operator@example.invalid' }], error: null })
    const response = await accountGet()
    expect(mocks.requireRole).toHaveBeenCalledWith('admin')
    expect(mocks.eq).toHaveBeenCalledWith('account_id', accountId)
    expect(mocks.eq).toHaveBeenCalledWith('access_scope', 'full')
    expect((await response.json()).requests[0].operator.email).toBe('operator@example.invalid')
  })

  it('approves with the full-scope RPC and the RLS-scoped client', async () => {
    mocks.readiness.FULL_TENANT_ACCESS_READY = true
    const expires = '2099-01-01T00:00:00Z'
    expect((await accountPost(post({ action: 'approve', expires_at: expires }), accountParams)).status).toBe(200)
    expect(mocks.eq).toHaveBeenCalledWith('account_id', accountId)
    expect(mocks.eq).toHaveBeenCalledWith('access_scope', 'full')
    expect(mocks.rpc).toHaveBeenCalledWith('decide_full_support_request', {
      p_request_id: requestId, p_approve: true, p_expires_at: expires,
    })
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
  })

  it('rejects requests with the full-scope RPC', async () => {
    mocks.readiness.FULL_TENANT_ACCESS_READY = true
    expect((await accountPost(post({ action: 'reject' }), accountParams)).status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith('decide_full_support_request', {
      p_request_id: requestId, p_approve: false, p_expires_at: null,
    })
  })

  it('rejects expired approvals and extra parameters', async () => {
    mocks.readiness.FULL_TENANT_ACCESS_READY = true
    expect((await accountPost(post({ action: 'approve', expires_at: '2000-01-01T00:00:00Z' }), accountParams)).status).toBe(400)
    expect((await accountPost(post({ action: 'revoke', account_id: 'other' }), accountParams)).status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not decide requests outside the current account', async () => {
    mocks.readiness.FULL_TENANT_ACCESS_READY = true
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null })
    expect((await accountPost(post({ action: 'reject' }), accountParams)).status).toBe(404)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('fails closed on authentication, rate limiting, and lookup errors', async () => {
    mocks.readiness.FULL_TENANT_ACCESS_READY = true
    mocks.requirePlatformOperator.mockRejectedValueOnce(new Error('forbidden'))
    expect((await platformPost(post({ reason: 'Configure' }), platformParams)).status).toBe(500)
    expect(mocks.rpc).not.toHaveBeenCalled()
    mocks.checkRateLimit.mockReturnValueOnce({ success: false })
    expect((await accountPost(post({ action: 'reject' }), accountParams)).status).toBe(429)
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: new Error('unavailable') })
    expect((await accountPost(post({ action: 'reject' }), accountParams)).status).toBe(500)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not leak database errors and handles conflicts', async () => {
    mocks.readiness.FULL_TENANT_ACCESS_READY = true
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '22023', message: 'private' } })
    const response = await platformPost(post({ reason: 'Configure' }), platformParams)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'WORKFLOW_CONFLICT' })
    mocks.rpc.mockResolvedValueOnce({ data: 'invalid', error: null })
    expect((await platformPost(post({ reason: 'Configure' }), platformParams)).status).toBe(500)
  })
})
