import { NextResponse } from 'next/server'
import { z } from 'zod'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

const requestIdSchema = z.string().uuid()
const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), expires_at: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ action: z.literal('reject') }).strict(),
  z.object({ action: z.literal('revoke') }).strict(),
])

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }) {
  try {
    const ctx = await requireRole('admin')
    const limit = checkRateLimit(`account:support-decision:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { requestId } = await params
    if (!requestIdSchema.safeParse(requestId).success) {
      return NextResponse.json({ error: 'INVALID_REQUEST' }, { status: 400 })
    }
    const body = await request.json().catch(() => null)
    const parsed = actionSchema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ error: 'INVALID_ACTION' }, { status: 400 })
    if (parsed.data.action === 'approve' && Date.parse(parsed.data.expires_at) <= Date.now()) {
      return NextResponse.json({ error: 'INVALID_EXPIRATION' }, { status: 400 })
    }

    const { data: supportRequest, error: lookupError } = await ctx.supabase
      .from('tenant_support_requests')
      .select('id')
      .eq('account_id', ctx.accountId)
      .eq('id', requestId)
      .eq('access_scope', 'summary')
      .maybeSingle()
    if (lookupError) throw lookupError
    if (!supportRequest) return NextResponse.json({ error: 'REQUEST_NOT_FOUND' }, { status: 404 })

    const result = parsed.data.action === 'revoke'
      ? await ctx.supabase.rpc('revoke_tenant_support_request', { p_request_id: requestId })
      : await ctx.supabase.rpc('decide_tenant_support_request', {
          p_request_id: requestId,
          p_approve: parsed.data.action === 'approve',
          p_expires_at: parsed.data.action === 'approve' ? parsed.data.expires_at : null,
        })
    if (result.error) {
      if (result.error.code === '22023') {
        return NextResponse.json({ error: 'WORKFLOW_CONFLICT' }, { status: 409 })
      }
      throw result.error
    }
    return NextResponse.json({ updated: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}
