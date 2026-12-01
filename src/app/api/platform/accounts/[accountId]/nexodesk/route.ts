import { createClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { requirePlatformOperator } from '@/lib/platform/operator'
import { toErrorResponse } from '@/lib/auth/account'
import { nexodeskGatewayConfig, readNexodeskBody } from '@/lib/nexodesk/gateway'
import { ensureNexodeskEndpoint } from '@/lib/nexodesk/events'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

type Params = { params: Promise<{ accountId: string }> }
const updateSchema = z.object({ enabled: z.boolean(), version: z.number().int().min(0) }).strict()
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Missing Supabase server configuration')
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } })
}

export async function GET(_request: Request, { params }: Params) {
  try {
    await requirePlatformOperator()
    const { accountId } = await params
    if (!z.uuid().safeParse(accountId).success) return json({ code: 'invalid_account' }, 400)
    const admin = adminClient()
    const account = await admin.from('accounts').select('id').eq('id', accountId).maybeSingle()
    if (account.error) throw account.error
    if (!account.data) return json({ code: 'not_found' }, 404)
    const { data, error } = await admin.from('account_nexodesk_access').select('enabled, version').eq('account_id', accountId).maybeSingle()
    if (error) throw error
    return json({ enabled: data?.enabled === true, version: data?.version ?? 0 })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    const operator = await requirePlatformOperator()
    const limit = checkRateLimit(`platform:nexodesk:${operator.user.id}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const site = process.env.NEXT_PUBLIC_SITE_URL
    if (!site || request.headers.get('origin') !== new URL(site).origin) return json({ code: 'origin_denied' }, 403)
    const { accountId } = await params
    if (!z.uuid().safeParse(accountId).success) return json({ code: 'invalid_account' }, 400)
    const body = await readNexodeskBody(request, 1024)
    if (!body) return json({ code: 'invalid_input' }, 400)
    let payload: unknown
    try { payload = JSON.parse(body.toString('utf8')) } catch (error) {
      if (error instanceof SyntaxError) return json({ code: 'invalid_input' }, 400)
      throw error
    }
    const parsed = updateSchema.safeParse(payload)
    if (!parsed.success) return json({ code: 'invalid_input' }, 400)
    // Disabling always remains possible, even if the gateway has been unconfigured.
    if (parsed.data.enabled) nexodeskGatewayConfig()
    const admin = adminClient()
    const { data, error } = await admin.rpc('set_nexodesk_access', {
      p_account_id: accountId, p_actor_user_id: operator.user.id,
      p_enabled: parsed.data.enabled, p_version: parsed.data.version,
    })
    if (error?.code === '40001') return json({ code: 'conflict' }, 409)
    if (error?.code === 'P0002') return json({ code: 'not_found' }, 404)
    if (error) throw error
    let events: 'active' | 'disabled' | 'error'
    try {
      events = (await ensureNexodeskEndpoint(admin, accountId, parsed.data.enabled)).events
    } catch (provisionError) {
      console.error('[platform-nexodesk] Event endpoint sync failed:', provisionError instanceof Error ? provisionError.name : 'UnknownError')
      events = 'error'
    }
    return json({ ...(data as Record<string, unknown>), events })
  } catch (error) {
    return toErrorResponse(error)
  }
}
