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
  adminFrom: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({ requireRole: mocks.requireRole, toErrorResponse: mocks.toErrorResponse }))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/platform/support-session', () => ({ supportAdminClient: mocks.supportAdminClient }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: mocks.checkRateLimit, rateLimitResponse: mocks.rateLimitResponse, RATE_LIMITS: { adminAction: {} },
}))

import { GET as ownerGet } from '@/app/api/account/destructive-requests/route'
import { POST as ownerDecision } from '@/app/api/account/destructive-requests/[requestId]/route'
import { GET as platformGet, POST as platformPost } from '@/app/api/platform/accounts/[accountId]/destructive-requests/route'

const accountId = 'ccca9ce6-6b13-4f4d-8a55-6b64464b3cee'
const requestId = '356473e2-c8c1-4adf-829f-778d9e3a8b12'
const contactId = 'a223a6f1-0c68-4f19-aab7-e82bc879f392'
const operatorId = '91a83be8-d327-41f3-916a-3b4b1b5b6b61'
const params = { params: Promise.resolve({ accountId }) }
const decisionParams = { params: Promise.resolve({ requestId }) }
const request = (body: unknown) => new Request('https://example.invalid/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: 'real-operator' } })
  mocks.requireRole.mockResolvedValue({ userId: 'owner', accountId, supabase: { from: mocks.from, rpc: mocks.rpc } })
  mocks.supportAdminClient.mockReturnValue({ from: mocks.from, rpc: mocks.rpc })
  mocks.toErrorResponse.mockImplementation(() => Response.json({ error: 'failed' }, { status: 500 }))
  mocks.checkRateLimit.mockReturnValue({ success: true })
  mocks.from.mockReturnValue({ select: mocks.select })
  mocks.select.mockReturnValue({ eq: mocks.eq })
  mocks.eq.mockReturnValue({ eq: mocks.eq, order: mocks.order, maybeSingle: mocks.maybeSingle })
  mocks.order.mockResolvedValue({ data: [], error: null })
  mocks.maybeSingle.mockResolvedValue({ data: { id: requestId }, error: null })
  mocks.rpc.mockResolvedValue({ data: requestId, error: null })
})

describe('destructive request routes', () => {
  it('scopes platform listings to the verified operator and account', async () => {
    const response = await platformGet(new Request('https://example.invalid/'), params)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.eq).toHaveBeenCalledWith('operator_user_id', 'real-operator')
    expect(mocks.eq).toHaveBeenCalledWith('account_id', accountId)
  })

  it('creates a contact request with the verified operator and specified target', async () => {
    const response = await platformPost(request({ action: 'delete_contact', target_contact_id: contactId, reason: '  Remove archived contact  ' }), params)
    expect(response.status).toBe(201)
    expect(mocks.rpc).toHaveBeenCalledWith('create_tenant_destructive_request', {
      p_account_id: accountId, p_operator_user_id: 'real-operator', p_action: 'delete_contact',
      p_target_contact_id: contactId, p_reason: 'Remove archived contact',
    })
  })

  it('rejects spoofed operators and invalid contact IDs', async () => {
    const spoof = await platformPost(request({ action: 'wipe_data', reason: 'Testing', operator_user_id: 'other' }), params)
    const invalid = await platformPost(request({ action: 'delete_contact', reason: 'Testing', target_contact_id: 'bad' }), params)
    expect(spoof.status).toBe(400)
    expect(invalid.status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('does not access platform data when operator authentication fails', async () => {
    mocks.requirePlatformOperator.mockRejectedValue(new Error('forbidden'))
    await platformPost(request({ action: 'delete_account', reason: 'Testing' }), params)
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
  })

  it('enriches only owner-visible requests with operators and account-scoped contacts', async () => {
    const snapshot = { name: 'Original', phone: '123', deleted_at: '2026-01-01' }
    mocks.order.mockResolvedValue({ data: [{ id: requestId, operator_user_id: operatorId, target_contact_id: contactId, target_contact_snapshot: snapshot }], error: null })
    const operatorRpc = vi.fn().mockResolvedValue({ data: [{ user_id: operatorId, full_name: 'Operator', email: 'operator@example.invalid' }], error: null })
    const contactIn = vi.fn().mockResolvedValue({ data: [{ id: contactId, name: 'Contact', phone: '123', deleted_at: '2026-01-01' }], error: null })
    const contactEq = vi.fn().mockReturnValue({ in: contactIn })
    mocks.adminFrom.mockReturnValue({ select: () => ({ eq: contactEq }) })
    mocks.supportAdminClient.mockReturnValue({ from: mocks.adminFrom, rpc: operatorRpc })
    const response = await ownerGet()
    const body = await response.json()
    expect(mocks.requireRole).toHaveBeenCalledWith('owner')
    expect(mocks.eq).toHaveBeenCalledWith('account_id', accountId)
    expect(contactEq).toHaveBeenCalledWith('account_id', accountId)
    expect(contactIn).toHaveBeenCalledWith('id', [contactId])
    expect(operatorRpc).toHaveBeenCalledWith('get_support_request_operators', { p_account_id: accountId, p_operator_ids: [operatorId] })
    expect(body.requests[0].contact.name).toBe('Contact')
    expect(body.requests[0].target_contact_snapshot).toEqual(snapshot)
    expect(mocks.select).toHaveBeenCalledWith(expect.stringContaining('target_contact_snapshot'))
    expect(body.requests[0].operator.email).toBe('operator@example.invalid')
  })

  it('surfaces operator identity lookup failures instead of showing an unverified profile email', async () => {
    mocks.order.mockResolvedValue({ data: [{ id: requestId, operator_user_id: operatorId, target_contact_id: null }], error: null })
    mocks.supportAdminClient.mockReturnValue({ rpc: vi.fn().mockResolvedValue({ data: null, error: new Error('unavailable') }) })
    const response = await ownerGet()
    expect(response.status).toBe(500)
  })

  it('does not query privileged enrichment if owner authorization fails', async () => {
    mocks.requireRole.mockRejectedValue(new Error('forbidden'))
    await ownerGet()
    await ownerDecision(request({ action: 'reject' }), decisionParams)
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('uses the owner-scoped RPC for decisions and the selected expiry', async () => {
    const response = await ownerDecision(request({ action: 'approve', expires_at: '2099-12-01T10:00:00Z' }), decisionParams)
    expect(response.status).toBe(200)
    expect(mocks.requireRole).toHaveBeenCalledWith('owner')
    expect(mocks.eq).toHaveBeenCalledWith('account_id', accountId)
    expect(mocks.rpc).toHaveBeenCalledWith('decide_tenant_destructive_request', {
      p_request_id: requestId, p_decision: 'approve', p_expires_at: '2099-12-01T10:00:00Z',
    })
  })

  it('rejects expired decisions and requests outside the current account', async () => {
    const expired = await ownerDecision(request({ action: 'approve', expires_at: '2000-01-01T00:00:00Z' }), decisionParams)
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null })
    const other = await ownerDecision(request({ action: 'revoke' }), decisionParams)
    expect(expired.status).toBe(400)
    expect(other.status).toBe(404)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('surfaces database conflicts without exposing details', async () => {
    mocks.rpc.mockResolvedValue({ error: { code: '22023', message: 'private' } })
    const response = await ownerDecision(request({ action: 'revoke' }), decisionParams)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'WORKFLOW_CONFLICT' })
  })
})
