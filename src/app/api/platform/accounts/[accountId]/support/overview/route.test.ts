import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requirePlatformOperator: vi.fn(),
  requireSupportSession: vi.fn(),
  supportAdminClient: vi.fn(),
  logSupportAudit: vi.fn(),
  from: vi.fn(),
  toErrorResponse: vi.fn(),
}))

vi.mock('@/lib/auth/account', () => ({ toErrorResponse: mocks.toErrorResponse }))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.requirePlatformOperator }))
vi.mock('@/lib/platform/support-session', () => ({
  requireSupportSession: mocks.requireSupportSession,
  supportAdminClient: mocks.supportAdminClient,
  logSupportAudit: mocks.logSupportAudit,
}))

import { GET } from './route'

const context = { params: Promise.resolve({ accountId: 'account-a' }) }

function dbQuery(result: { data: unknown; error: unknown; count?: number }) {
  const query = {
    select: () => query,
    eq: () => query,
    is: () => query,
    gte: () => query,
    order: () => query,
    limit: () => query,
    maybeSingle: async () => result,
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  }
  return query
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requirePlatformOperator.mockResolvedValue({ user: { id: 'operator-a', email: 'operator@example.invalid' } })
  mocks.requireSupportSession.mockResolvedValue({ id: 'session-a' })
  mocks.logSupportAudit.mockResolvedValue(undefined)
  mocks.toErrorResponse.mockImplementation(() => Response.json({ error: 'failed' }, { status: 500 }))
  mocks.from.mockImplementation((table: string) => dbQuery({
    data: table === 'accounts' ? { id: 'account-a', name: 'Account' } : table === 'ai_configs' || table === 'whatsapp_config' ? null : [],
    count: 0,
    error: null,
  }))
  mocks.supportAdminClient.mockReturnValue({ from: mocks.from })
})

describe('support overview', () => {
  it('audits the result, rechecks access, and disables response caching', async () => {
    const response = await GET(new Request('https://example.invalid'), context)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.requireSupportSession).toHaveBeenCalledTimes(2)
    expect(mocks.logSupportAudit).toHaveBeenCalledOnce()
  })

  it('does not return tenant data if the authorization is revoked during the request', async () => {
    mocks.requireSupportSession.mockResolvedValueOnce({ id: 'session-a' }).mockRejectedValueOnce(new Error('revoked'))
    const response = await GET(new Request('https://example.invalid'), context)
    expect(response.status).toBe(500)
    expect(mocks.logSupportAudit).not.toHaveBeenCalled()
    expect(await response.text()).not.toContain('Account')
  })

  it('does not return tenant data if a different session replaces the first', async () => {
    mocks.requireSupportSession.mockResolvedValueOnce({ id: 'session-a' }).mockResolvedValueOnce({ id: 'session-b' })
    const response = await GET(new Request('https://example.invalid'), context)
    expect(response.status).toBe(403)
    expect(mocks.logSupportAudit).not.toHaveBeenCalled()
  })

  it('does not disguise database errors as zero counts', async () => {
    mocks.from.mockImplementation((table: string) => dbQuery({
      data: table === 'accounts' ? { id: 'account-a', name: 'Account' } : [],
      error: table === 'contacts' ? new Error('database unavailable') : null,
    }))
    const response = await GET(new Request('https://example.invalid'), context)
    expect(response.status).toBe(500)
    expect(mocks.logSupportAudit).not.toHaveBeenCalled()
  })

  it('does not return data if the audit write fails', async () => {
    mocks.logSupportAudit.mockRejectedValue(new Error('audit unavailable'))
    const response = await GET(new Request('https://example.invalid'), context)
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('Account')
  })
})
