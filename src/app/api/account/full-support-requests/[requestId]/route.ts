import { NextResponse } from 'next/server'
import { z } from 'zod'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { FULL_TENANT_ACCESS_READY } from '@/lib/platform/full-support-readiness'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

const uuid = z.string().uuid()
const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), expires_at: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ action: z.literal('reject') }).strict(),
  z.object({ action: z.literal('revoke') }).strict(),
])
const headers = { 'Cache-Control': 'private, no-store' }

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }) {
  try {
    const ctx = await requireRole('admin')
    // Revocation must remain possible if full access is disabled after a request exists.
    const body = await request.json().catch(() => null)
    const parsed = actionSchema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ error: 'INVALID_ACTION' }, { status: 400, headers })
    if (!FULL_TENANT_ACCESS_READY && parsed.data.action !== 'revoke') {
      return NextResponse.json({ error: 'FULL_SUPPORT_UNAVAILABLE' }, { status: 503, headers })
    }
    const limit = checkRateLimit(`account:full-support-decision:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { requestId } = await params
    if (!uuid.safeParse(requestId).success) return NextResponse.json({ error: 'INVALID_REQUEST' }, { status: 400, headers })
    if (parsed.data.action === 'approve' && Date.parse(parsed.data.expires_at) <= Date.now()) {
      return NextResponse.json({ error: 'INVALID_EXPIRATION' }, { status: 400, headers })
    }
    const { data: supportRequest, error: lookupError } = await ctx.supabase.from('tenant_support_requests')
      .select('id')
      .eq('account_id', ctx.accountId)
      .eq('id', requestId)
      .eq('access_scope', 'full')
      .maybeSingle()
    if (lookupError) throw lookupError
    if (!supportRequest) return NextResponse.json({ error: 'REQUEST_NOT_FOUND' }, { status: 404, headers })
    const result = parsed.data.action === 'revoke'
      ? await ctx.supabase.rpc('revoke_tenant_support_request', { p_request_id: requestId })
      : await ctx.supabase.rpc('decide_full_support_request', {
          p_request_id: requestId,
          p_approve: parsed.data.action === 'approve',
          p_expires_at: parsed.data.action === 'approve' ? parsed.data.expires_at : null,
        })
    if (result.error) {
      if (result.error.code === '22023') return NextResponse.json({ error: 'WORKFLOW_CONFLICT' }, { status: 409, headers })
      throw result.error
    }
    return NextResponse.json({ updated: true }, { headers })
  } catch (error) {
    return toErrorResponse(error)
  }
}
