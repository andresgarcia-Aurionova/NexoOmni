import { ForbiddenError, UnauthorizedError } from '@/lib/auth/account'
import { requireNexodeskAccess } from '@/lib/account/nexodesk'
import { nexodeskGatewayConfig, signNexodeskRequest, isNexodeskTarget, readNexodeskBody } from '@/lib/nexodesk/gateway'
import { accountPbxConnectSources, withConnectSources } from '@/lib/nexodesk/phone'
import { hasMinRole } from '@/lib/auth/roles'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const failure = (status: number, code: string) => Response.json(
  { error: { code, message: code } },
  { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } },
)

async function forward(request: Request) {
  try {
    const url = new URL(request.url)
    if (!isNexodeskTarget(url.pathname) || url.search) return failure(404, 'not_found')
    const context = await requireNexodeskAccess()
    if (url.pathname.startsWith('/desk/api/') && url.pathname !== '/desk/api/session') {
      const account = request.headers.get('x-nexodesk-account')
      const user = request.headers.get('x-nexodesk-user')
      if (!account || !user) return failure(403, 'context_required')
      if (account !== context.accountId || user !== context.userId) return failure(403, 'context_changed')
    }
    const limit = checkRateLimit(`nexodesk:${context.userId}`, RATE_LIMITS.publicApi)
    if (!limit.success) return rateLimitResponse(limit)
    if (request.method !== 'GET' && !hasMinRole(context.role, 'agent')) return failure(403, 'read_only')
    const config = nexodeskGatewayConfig()
    if (request.headers.get('sec-fetch-site') === 'cross-site' ||
        (request.method !== 'GET' && request.headers.get('origin') !== config.publicOrigin)) {
      return failure(403, 'origin_denied')
    }
    const body = await readNexodeskBody(request)
    if (!body) return failure(400, 'invalid_body')
    const headers = new Headers(signNexodeskRequest(context, request.method, url.pathname, body, config.key))
    if (request.method !== 'GET') headers.set('Content-Type', 'application/json')
    // Never forward cookies, Authorization, user-supplied identity headers or redirects.
    const upstream = await fetch(`${config.upstream}${url.pathname}`, {
      method: request.method, headers, body: request.method === 'GET' ? undefined : new Uint8Array(body),
      cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(20_000),
    })
    if (upstream.status >= 300 && upstream.status < 400) return failure(502, 'upstream_redirect_denied')
    const responseHeaders = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    for (const name of ['Content-Type', 'Content-Security-Policy', 'Referrer-Policy']) {
      const value = upstream.headers.get(name)
      if (value) responseHeaders.set(name, value)
    }
    const policy = responseHeaders.get('Content-Security-Policy')
    if (policy && /^text\/html/i.test(responseHeaders.get('Content-Type') ?? '')) {
      // Only the account's own PBX is allowed so the embedded NexPhone can register; failures keep the strict policy.
      const sources = await accountPbxConnectSources(context.accountId).catch(() => [])
      responseHeaders.set('Content-Security-Policy', withConnectSources(policy, sources))
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders })
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      if (request.method === 'GET' && /^\/desk\/?$/.test(new URL(request.url).pathname)) {
        return new Response(null, { status: 303, headers: { Location: '/login', 'Cache-Control': 'no-store' } })
      }
      return failure(401, 'authentication_required')
    }
    if (error instanceof ForbiddenError) return failure(403, 'nexodesk_disabled')
    console.error('[nexodesk-gateway] Request failed:', error instanceof Error ? error.name : 'UnknownError')
    return failure(503, 'nexodesk_unavailable')
  }
}

export const GET = forward
export const POST = forward
export const PATCH = forward
