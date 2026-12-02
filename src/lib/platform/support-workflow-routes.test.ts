import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requirePlatformOperator: vi.fn(),
  requireRole: vi.fn(),
  supportAdminClient: vi.fn(),
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
  toErrorResponse: vi.fn(),
  rpc: vi.fn(),
  maybeSingle: vi.fn(),
  eq: vi.fn(),
  order: vi.fn(),
  select: vi.fn(),
  from: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: mocks.requireRole,
  toErrorResponse: mocks.toErrorResponse,
  ForbiddenError: class ForbiddenError extends Error {},
}))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/platform/support-session', () => ({ supportAdminClient: mocks.supportAdminClient }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitResponse: mocks.rateLimitResponse,
  RATE_LIMITS: { adminAction: {} },
}))

import { GET as platformGet, POST as platformPost } from '@/app/api/platform/accounts/[accountId]/support-workflow/route'
import { POST as decisionPost } from '@/app/api/account/support-requests/[requestId]/route'
import { GET as requestsGet } from '@/app/api/account/support-requests/route'

const accountId = 'ccca9ce6-6b13-4f4d-8a55-6b64464b3cee'
const requestId = '356473e2-c8c1-4adf-829f-778d9e3a8b12'
const operatorId = '91a83be8-d327-41f3-916a-3b4b1b5b6b61'

function request(body: unknown) {
  return new Request('https://example.invalid/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: 'real-operator' } })
  mocks.requireRole.mockResolvedValue({
    userId: 'admin-user',
    accountId,
    supabase: { from: mocks.from, rpc: mocks.rpc },
  })
  mocks.supportAdminClient.mockReturnValue({ from: mocks.from, rpc: mocks.rpc })
  mocks.checkRateLimit.mockReturnValue({ success: true })
  mocks.toErrorResponse.mockImplementation(() => Response.json({ error: 'failed' }, { status: 500 }))
  mocks.from.mockReturnValue({ select: mocks.select })
  mocks.select.mockReturnValue({ eq: mocks.eq })
  mocks.eq.mockReturnValue({ eq: mocks.eq, order: mocks.order, maybeSingle: mocks.maybeSingle })
  mocks.maybeSingle.mockResolvedValue({ data: { id: requestId }, error: null })
  mocks.order.mockResolvedValue({ data: [], error: null })
  mocks.rpc.mockResolvedValue({ data: requestId, error: null })
})

describe('support workflow routes', () => {
  it('only lists requests created by the authenticated operator on the selected account', async () => {
    const response = await platformGet(new Request('https://example.invalid/'), {
      params: Promise.resolve({ accountId }),
    })
    expect(response.status).toBe(200)
    expect(mocks.eq).toHaveBeenCalledWith('operator_user_id', 'real-operator')
    expect(mocks.eq).toHaveBeenCalledWith('account_id', accountId)
    expect(mocks.eq).toHaveBeenCalledWith('access_scope', 'summary')
    expect(await response.json()).toEqual({ state: 'review', requests: [] })
  })

  it('uses the verified operator identity and trims request reasons', async () => {
    const response = await platformPost(request({ action: 'request', reason: '  Diagnose channel  ' }), {
      params: Promise.resolve({ accountId }),
    })
    expect(response.status).toBe(201)
    expect(mocks.rpc).toHaveBeenCalledWith('create_tenant_support_request', {
      p_account_id: accountId,
      p_operator_user_id: 'real-operator',
      p_reason: 'Diagnose channel',
    })
  })

  it('rejects attempts to supply a different operator identity', async () => {
    const response = await platformPost(request({ action: 'request', reason: 'Support', operator_user_id: 'other' }), {
      params: Promise.resolve({ accountId }),
    })
    expect(response.status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not execute platform writes when operator authentication fails', async () => {
    mocks.requirePlatformOperator.mockRejectedValue(new Error('forbidden'))
    await platformPost(request({ action: 'setup' }), { params: Promise.resolve({ accountId }) })
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('reports database transition conflicts without leaking the database error', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '22023', message: 'private' } })
    const response = await platformPost(request({ action: 'delivered' }), { params: Promise.resolve({ accountId }) })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'WORKFLOW_CONFLICT' })
  })

  it('reports an open identity operation blocking delivery', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '55000', message: 'private' } })
    const response = await platformPost(request({ action: 'delivered' }), { params: Promise.resolve({ accountId }) })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'IDENTITY_OPERATION_PENDING' })
  })

  it('requires admin and restricts listing to the current account', async () => {
    const response = await requestsGet()
    expect(response.status).toBe(200)
    expect(mocks.requireRole).toHaveBeenCalledWith('admin')
    expect(mocks.eq).toHaveBeenCalledWith('account_id', accountId)
    expect(mocks.eq).toHaveBeenCalledWith('access_scope', 'summary')
  })

  it('loads the authenticated operator email only for account-visible requests', async () => {
    mocks.order.mockResolvedValue({ data: [{ id: requestId, operator_user_id: operatorId }], error: null })
    mocks.rpc.mockResolvedValue({ data: [{ user_id: operatorId, full_name: 'Operator', email: 'auth@example.invalid' }], error: null })
    const response = await requestsGet()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.rpc).toHaveBeenCalledWith('get_support_request_operators', {
      p_account_id: accountId, p_operator_ids: [operatorId],
    })
    expect((await response.json()).requests[0].operator.email).toBe('auth@example.invalid')
  })

  it('fails closed if the operator identity lookup fails', async () => {
    mocks.order.mockResolvedValue({ data: [{ id: requestId, operator_user_id: operatorId }], error: null })
    mocks.rpc.mockResolvedValue({ data: null, error: new Error('unavailable') })
    expect((await requestsGet()).status).toBe(500)
  })

  it('does not access requests when the caller fails the admin check', async () => {
    mocks.requireRole.mockRejectedValue(new Error('forbidden'))
    await requestsGet()
    await decisionPost(request({ action: 'reject' }), { params: Promise.resolve({ requestId }) })
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not decide requests outside the current account', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null })
    const response = await decisionPost(request({ action: 'reject' }), { params: Promise.resolve({ requestId }) })
    expect(response.status).toBe(404)
    expect(mocks.eq).toHaveBeenCalledWith('account_id', accountId)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('uses the RLS-scoped client and passes the customer selected expiration', async () => {
    const expiresAt = '2099-12-01T10:00:00Z'
    const response = await decisionPost(request({ action: 'approve', expires_at: expiresAt }), {
      params: Promise.resolve({ requestId }),
    })
    expect(response.status).toBe(200)
    expect(mocks.requireRole).toHaveBeenCalledWith('admin')
    expect(mocks.eq).toHaveBeenCalledWith('access_scope', 'summary')
    expect(mocks.rpc).toHaveBeenCalledWith('decide_tenant_support_request', {
      p_request_id: requestId,
      p_approve: true,
      p_expires_at: expiresAt,
    })
  })

  it('rejects expired approvals and unexpected decision fields', async () => {
    const expired = await decisionPost(request({ action: 'approve', expires_at: '2000-01-01T00:00:00Z' }), {
      params: Promise.resolve({ requestId }),
    })
    const extra = await decisionPost(request({ action: 'revoke', account_id: 'other' }), {
      params: Promise.resolve({ requestId }),
    })
    expect(expired.status).toBe(400)
    expect(extra.status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('uses the revoke RPC rather than updating the request directly', async () => {
    const response = await decisionPost(request({ action: 'revoke' }), { params: Promise.resolve({ requestId }) })
    expect(response.status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith('revoke_tenant_support_request', { p_request_id: requestId })
  })

  it('stops rate-limited decisions before accessing a request', async () => {
    mocks.checkRateLimit.mockReturnValue({ success: false })
    mocks.rateLimitResponse.mockReturnValue(Response.json({ error: 'rate limited' }, { status: 429 }))
    const response = await decisionPost(request({ action: 'reject' }), { params: Promise.resolve({ requestId }) })
    expect(response.status).toBe(429)
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})
