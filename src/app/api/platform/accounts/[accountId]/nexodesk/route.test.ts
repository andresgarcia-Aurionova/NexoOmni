import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ operator: vi.fn(), createClient: vi.fn(), rpc: vi.fn(), maybeSingle: vi.fn(), ensure: vi.fn() }))
vi.mock('@/lib/platform/operator', () => ({ requirePlatformOperator: mocks.operator }))
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }))
vi.mock('@/lib/nexodesk/events', () => ({ ensureNexodeskEndpoint: mocks.ensure }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }), RATE_LIMITS: { adminAction: {} }, rateLimitResponse: vi.fn(),
}))
import { ForbiddenError } from '@/lib/auth/account'
import { GET, PATCH } from './route'
const accountId = '11111111-1111-4111-8111-111111111111'
const actorId = '22222222-2222-4222-8222-222222222222'
const params = { params: Promise.resolve({ accountId }) }
const request = (body: unknown, origin = 'https://suite.example.invalid') => new Request(`https://suite.example.invalid/api/platform/accounts/${accountId}/nexodesk`, {
  method: 'PATCH', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.example.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-only')
  vi.stubEnv('NEXODESK_GATEWAY_KEY', '19'.repeat(32))
  vi.stubEnv('NEXODESK_INTERNAL_URL', 'https://desk-private.example.invalid')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://suite.example.invalid')
  mocks.operator.mockResolvedValue({ user: { id: actorId } })
  mocks.rpc.mockResolvedValue({ data: { enabled: true, version: 1 }, error: null })
  mocks.ensure.mockImplementation(async (_admin: unknown, _account: string, enabled: boolean) => ({ events: enabled ? 'active' : 'disabled' }))
  mocks.maybeSingle.mockResolvedValue({ data: { id: accountId }, error: null })
  const query = { select: () => query, eq: () => query, maybeSingle: mocks.maybeSingle }
  mocks.createClient.mockReturnValue({ from: () => query, rpc: mocks.rpc })
})
afterEach(() => vi.unstubAllEnvs())

describe('platform-only NexoDesk activation', () => {
  it('uses the verified platform actor and expected version in an atomic RPC', async () => {
    expect((await PATCH(request({ enabled: true, version: 0 }), params)).status).toBe(200)
    expect(mocks.rpc).toHaveBeenCalledWith('set_nexodesk_access', {
      p_account_id: accountId, p_actor_user_id: actorId, p_enabled: true, p_version: 0,
    })
  })
  it('defaults to disabled only when the account exists and the access row is absent', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { id: accountId }, error: null }).mockResolvedValueOnce({ data: null, error: null })
    const response = await GET(new Request('https://suite.example.invalid/'), params)
    expect(await response.json()).toEqual({ enabled: false, version: 0 })
  })
  it('denies tenant administrators before creating an admin database client', async () => {
    mocks.operator.mockRejectedValue(new ForbiddenError())
    expect((await PATCH(request({ enabled: true, version: 0 }), params)).status).toBe(403)
    expect(mocks.createClient).not.toHaveBeenCalled()
  })
  it('rejects forged actors, cross-site requests and stale activation changes', async () => {
    expect((await PATCH(request({ enabled: true, version: 0, actorId: 'forged' }), params)).status).toBe(400)
    expect((await PATCH(request({ enabled: true, version: 0 }, 'https://other.example.invalid'), params)).status).toBe(403)
    expect(mocks.rpc).not.toHaveBeenCalled()
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '40001' } })
    expect((await PATCH(request({ enabled: false, version: 1 }), params)).status).toBe(409)
  })
  it('can disable even when the upstream has been unconfigured', async () => {
    vi.stubEnv('NEXODESK_GATEWAY_KEY', '')
    expect((await PATCH(request({ enabled: false, version: 1 }), params)).status).toBe(200)
  })
  it('syncs the managed event endpoint after the toggle and reports sync failures', async () => {
    const response = await PATCH(request({ enabled: true, version: 0 }), params)
    expect(await response.json()).toEqual({ enabled: true, version: 1, events: 'active' })
    expect(mocks.ensure).toHaveBeenCalledWith(expect.anything(), accountId, true)
    mocks.ensure.mockRejectedValueOnce(new Error('db down'))
    const failed = await PATCH(request({ enabled: true, version: 1 }), params)
    expect(failed.status).toBe(200)
    expect((await failed.json()).events).toBe('error')
  })
  it('does not touch event endpoints when the toggle itself fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '40001' } })
    await PATCH(request({ enabled: true, version: 0 }), params)
    expect(mocks.ensure).not.toHaveBeenCalled()
  })
})
