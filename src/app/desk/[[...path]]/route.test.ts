import { createHash, createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ access: vi.fn(), fetch: vi.fn(), pbx: vi.fn() }))
vi.mock('@/lib/account/nexodesk', () => ({ requireNexodeskAccess: mocks.access }))
vi.mock('@/lib/nexodesk/phone', async (original) => ({ ...await original<typeof import('@/lib/nexodesk/phone')>(), accountPbxConnectSources: mocks.pbx }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }), RATE_LIMITS: { publicApi: {} }, rateLimitResponse: vi.fn(),
}))
import { ForbiddenError, UnauthorizedError } from '@/lib/auth/account'
import { GET, POST } from './route'
const accountId = '11111111-1111-4111-8111-111111111111'
const userId = '22222222-2222-4222-8222-222222222222'
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', mocks.fetch)
  vi.stubEnv('NEXODESK_GATEWAY_KEY', '19'.repeat(32))
  vi.stubEnv('NEXODESK_INTERNAL_URL', 'https://desk-private.example.invalid')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://suite.example.invalid')
  mocks.access.mockResolvedValue({ accountId, userId, role: 'agent' })
  mocks.fetch.mockImplementation(async () => Response.json({ data: [] }))
  mocks.pbx.mockResolvedValue([])
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })
const request = (path = '/desk/api/tickets', origin = 'https://suite.example.invalid') => new Request(`https://suite.example.invalid${path}`, {
  method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: 'private-session=not-for-upstream', 'X-Nexodesk-Context': 'forged', 'X-Nexodesk-Account': accountId, 'X-Nexodesk-User': userId },
  body: JSON.stringify({ title: 'Prueba ficticia' }),
})

describe('NexoDesk same-origin gateway', () => {
  it('signs the validated identity and exact body without forwarding session cookies', async () => {
    expect((await POST(request())).status).toBe(200)
    expect(mocks.fetch).toHaveBeenCalledOnce()
    const [url, options] = mocks.fetch.mock.calls[0]
    expect(url).toBe('https://desk-private.example.invalid/desk/api/tickets')
    const headers: Headers = options.headers
    expect(headers.get('Cookie')).toBeNull()
    expect(headers.get('Authorization')).toBeNull()
    const encoded = headers.get('X-Nexodesk-Context')!
    const signed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    expect(signed).toMatchObject({ v: 1, accountId, userId, role: 'agent', method: 'POST', target: '/desk/api/tickets' })
    expect(signed.bodyHash).toBe(createHash('sha256').update(options.body).digest('hex'))
    expect(headers.get('X-Nexodesk-Signature')).toBe(createHmac('sha256', Buffer.from('19'.repeat(32), 'hex')).update(`v1\n${encoded}`).digest('hex'))
    expect(options.redirect).toBe('manual')
  })
  it.each([
    { error: new UnauthorizedError(), status: 401 },
    { error: new ForbiddenError(), status: 403 },
  ])('does not contact upstream when access fails ($status)', async ({ error, status }) => {
    mocks.access.mockRejectedValue(error)
    expect((await GET(new Request('https://suite.example.invalid/desk/api/tickets'))).status).toBe(status)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
  it('blocks cross-origin writes, forged tenants and viewer writes', async () => {
    expect((await POST(request('/desk/api/tickets', 'https://attacker.example.invalid'))).status).toBe(403)
    expect((await POST(request('/desk/api/tickets?tenant=other'))).status).toBe(404)
    mocks.access.mockResolvedValue({ accountId, userId, role: 'viewer' })
    expect((await POST(request())).status).toBe(403)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
  it('blocks sandbox paths, path traversal and oversized bodies', async () => {
    expect((await POST(request('/desk/api/demo/nexoomni/events'))).status).toBe(404)
    expect((await POST(request('/desk/assets/%2e%2e%2fsecret'))).status).toBe(404)
    const oversized = new Request('https://suite.example.invalid/desk/api/tickets', {
      method: 'POST', headers: { Origin: 'https://suite.example.invalid', 'Content-Type': 'application/json', 'X-Nexodesk-Account': accountId, 'X-Nexodesk-User': userId },
      body: JSON.stringify({ text: 'a'.repeat(65 * 1024) }),
    })
    expect((await POST(oversized)).status).toBe(400)
    expect((await POST(request('/desk/integrations/nexoomni/events'))).status).toBe(404)
    expect((await POST(request('/desk/api/inbox/not-a-uuid/reply'))).status).toBe(404)
    expect((await POST(request('/desk/api/tickets/7/messages/0/resend'))).status).toBe(404)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
  it.each([
    '/desk/api/inbox', '/desk/api/inbox/33333333-3333-4333-8333-333333333333/reply',
    '/desk/api/tickets/7/reply', '/desk/api/tickets/7/messages', '/desk/api/tickets/7/suggestions',
    '/desk/api/kb', '/desk/api/kb/4/use', '/desk/api/settings', '/desk/api/reports', '/desk/api/calls',
    '/desk/api/tickets/bulk', '/desk/api/tickets/7/presence', '/desk/api/tickets/7/portal-link', '/desk/api/tickets/7/problem',
    '/desk/api/tickets/7/assist', '/desk/api/problems/3', '/desk/api/changes/2/decision', '/desk/api/catalog/5/request',
        '/desk/api/tickets/7/messages/12/resend',
  ])('forwards the helpdesk module path %s', async (path) => {
    expect((await POST(request(path))).status).toBe(200)
    expect(mocks.fetch.mock.calls[0][0]).toBe(`https://desk-private.example.invalid${path}`)
  })
  it('never retries writes or follows redirects to other services', async () => {
    mocks.fetch.mockResolvedValue(new Response(null, { status: 307, headers: { Location: 'https://other.example.invalid' } }))
    expect((await POST(request())).status).toBe(502)
    expect(mocks.fetch).toHaveBeenCalledOnce()
  })
  it('rejects stale browser context rather than writing into a newly selected account', async () => {
    mocks.access.mockResolvedValue({ accountId: '33333333-3333-4333-8333-333333333333', userId, role: 'agent' })
    expect((await POST(request())).status).toBe(403)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
  it('lets the desk document reach only the account PBX for the embedded phone', async () => {
    const strict = "default-src 'self'; connect-src 'self'; frame-ancestors 'none'"
    mocks.pbx.mockResolvedValue(['https://pbx.example.invalid:8088', 'wss://pbx.example.invalid:8088'])
    mocks.fetch.mockResolvedValue(new Response('<html></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': strict } }))
    const response = await GET(new Request('https://suite.example.invalid/desk/'))
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'self'; connect-src 'self' https://pbx.example.invalid:8088 wss://pbx.example.invalid:8088; frame-ancestors 'none'")
    expect(mocks.pbx).toHaveBeenCalledWith(accountId)
    mocks.pbx.mockRejectedValue(new Error('lookup failed'))
    mocks.fetch.mockResolvedValue(new Response('<html></html>', { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': strict } }))
    expect((await GET(new Request('https://suite.example.invalid/desk/'))).headers.get('Content-Security-Policy')).toBe(strict)
  })
  it('sends an unauthenticated document navigation to the existing sign-in page', async () => {
    mocks.access.mockRejectedValue(new UnauthorizedError())
    const response = await GET(new Request('https://suite.example.invalid/desk/'))
    expect(response.status).toBe(303)
    expect(response.headers.get('Location')).toBe('/login')
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
})
