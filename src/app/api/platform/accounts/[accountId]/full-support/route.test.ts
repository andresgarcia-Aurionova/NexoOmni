import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requirePlatformOperator: vi.fn(),
  supportAdminClient: vi.fn(),
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
  toErrorResponse: vi.fn(),
  rpc: vi.fn(),
  maybeSingle: vi.fn(),
}))
vi.mock('@/lib/auth/account', () => ({ toErrorResponse: mocks.toErrorResponse }))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/platform/support-session', () => ({ supportAdminClient: mocks.supportAdminClient }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: mocks.checkRateLimit, rateLimitResponse: mocks.rateLimitResponse, RATE_LIMITS: { adminAction: {} },
}))

import { DELETE, GET, POST } from './route'

const accountId = 'ccca9ce6-6b13-4f4d-8a55-6b64464b3cee'
const requestId = '356473e2-c8c1-4adf-829f-778d9e3a8b12'
const sessionId = '91a83be8-d327-41f3-916a-3b4b1b5b6b61'
const params = { params: Promise.resolve({ accountId }) }
const input = { request_id: requestId, reason: '  Configure account  ', minutes: 60 }

function req(method: string, body: unknown) {
  return new Request('https://example.invalid/', {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: 'real-operator' } })
  mocks.supportAdminClient.mockReturnValue({ rpc: mocks.rpc })
  mocks.checkRateLimit.mockReturnValue({ success: true })
  mocks.rateLimitResponse.mockReturnValue(Response.json({ error: 'RATE_LIMITED' }, { status: 429 }))
  mocks.toErrorResponse.mockReturnValue(Response.json({ error: 'failed' }, { status: 500 }))
  mocks.rpc.mockResolvedValue({ data: sessionId, error: null })
  mocks.maybeSingle.mockResolvedValue({ data: null, error: null })
})

describe('full support session routes', () => {
  it('authenticates before accessing the privileged client for every operation', async () => {
    mocks.requirePlatformOperator.mockRejectedValue(new Error('forbidden'))
    await GET(new Request(`https://example.invalid/?session_id=${sessionId}`), params)
    await POST(req('POST', input), params)
    await DELETE(req('DELETE', { session_id: sessionId }), params)
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('opens only for the authenticated operator and returns no-store', async () => {
    const response = await POST(req('POST', input), params)
    expect(response.status).toBe(201)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ session_id: sessionId })
    expect(mocks.rpc).toHaveBeenCalledWith('open_full_support_session', {
      p_account_id: accountId, p_operator_user_id: 'real-operator',
      p_request_id: requestId, p_reason: 'Configure account', p_minutes: 60,
    })
  })

  it('permits a null request only through the database lifecycle check', async () => {
    await POST(req('POST', { ...input, request_id: null }), params)
    expect(mocks.rpc).toHaveBeenCalledWith('open_full_support_session', expect.objectContaining({ p_request_id: null }))
  })

  it.each([
    { ...input, operator_user_id: 'someone-else' },
    { ...input, minutes: 4 },
    { ...input, minutes: 481 },
    { ...input, minutes: 1.5 },
    { ...input, reason: '  ' },
    { ...input, request_id: 'invalid' },
  ])('rejects invalid or forged inputs', async (body) => {
    const response = await POST(req('POST', body), params)
    expect(response.status).toBe(400)
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
  })

  it('validates a session against the account and verified operator', async () => {
    const session = { id: sessionId, account_id: accountId, reason: 'Support', expires_at: '2099-01-01T00:00:00Z' }
    mocks.maybeSingle.mockResolvedValue({ data: session, error: null })
    mocks.rpc.mockReturnValue({ maybeSingle: mocks.maybeSingle })
    const response = await GET(new Request(`https://example.invalid/?session_id=${sessionId}`), params)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ session })
    expect(mocks.rpc).toHaveBeenCalledWith('get_full_support_session', {
      p_session_id: sessionId, p_account_id: accountId, p_operator_user_id: 'real-operator',
    })
  })

  it('does not turn a missing or revoked session into access', async () => {
    mocks.rpc.mockReturnValue({ maybeSingle: mocks.maybeSingle })
    const response = await GET(new Request(`https://example.invalid/?session_id=${sessionId}`), params)
    expect(await response.json()).toEqual({ session: null })
  })

  it('does not return an expired session even when the database returned it', async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: { id: sessionId, account_id: accountId, reason: 'Support', expires_at: '2000-01-01T00:00:00Z' },
      error: null,
    })
    mocks.rpc.mockReturnValue({ maybeSingle: mocks.maybeSingle })
    const response = await GET(new Request(`https://example.invalid/?session_id=${sessionId}`), params)
    expect(await response.json()).toEqual({ session: null })
  })

  it.each([
    { id: sessionId, account_id: requestId, reason: 'Support', expires_at: '2099-01-01T00:00:00Z' },
    { id: requestId, account_id: accountId, reason: 'Support', expires_at: '2099-01-01T00:00:00Z' },
    { id: sessionId, account_id: accountId, reason: 'Support', expires_at: 'invalid' },
  ])('does not accept an invalid session response', async (session) => {
    mocks.maybeSingle.mockResolvedValue({ data: session, error: null })
    mocks.rpc.mockReturnValue({ maybeSingle: mocks.maybeSingle })
    expect((await GET(new Request(`https://example.invalid/?session_id=${sessionId}`), params)).status).toBe(500)
  })

  it('closes the named session for the authenticated operator', async () => {
    const response = await DELETE(req('DELETE', { session_id: sessionId }), params)
    expect(response.status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith('close_full_support_session', {
      p_session_id: sessionId, p_account_id: accountId, p_operator_user_id: 'real-operator',
    })
  })

  it.each(['POST', 'DELETE'])('reports authorization failures from %s without leaking details', async (method) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'private' } })
    const response = method === 'POST'
      ? await POST(req('POST', input), params)
      : await DELETE(req('DELETE', { session_id: sessionId }), params)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'SUPPORT_AUTHORIZATION_REQUIRED' })
  })

  it('surfaces database errors and invalid success responses', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000' } })
      .mockResolvedValueOnce({ data: null, error: null })
    expect((await POST(req('POST', input), params)).status).toBe(500)
    expect((await POST(req('POST', input), params)).status).toBe(500)
  })

  it('rate limits opening without preventing an operator from closing a session', async () => {
    mocks.checkRateLimit.mockReturnValue({ success: false })
    expect((await POST(req('POST', input), params)).status).toBe(429)
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
    expect((await DELETE(req('DELETE', { session_id: sessionId }), params)).status).toBe(200)
  })

  it('rejects invalid session identifiers without accessing the database', async () => {
    expect((await GET(new Request('https://example.invalid/?session_id=invalid'), params)).status).toBe(400)
    expect((await DELETE(req('DELETE', { session_id: 'invalid' }), params)).status).toBe(400)
    expect((await POST(req('POST', input), { params: Promise.resolve({ accountId: 'invalid' }) })).status).toBe(400)
    expect(mocks.supportAdminClient).not.toHaveBeenCalled()
  })
})
