import { NextResponse } from 'next/server'
import { z } from 'zod'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

const uuid = z.string().uuid()
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), expires_at: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ action: z.literal('reject') }).strict(),
  z.object({ action: z.literal('revoke') }).strict(),
])

export async function POST(request: Request, { params }: { params: Promise<{ requestId: string }> }) {
  try {
    const ctx = await requireRole('owner')
    const limit = checkRateLimit(`account:destructive-decision:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { requestId } = await params
    const body = await request.json().catch(() => null)
    const parsed = schema.safeParse(body)
    if (!uuid.safeParse(requestId).success || !parsed.success) return NextResponse.json({ error: 'INVALID_ACTION' }, { status: 400 })
    if (parsed.data.action === 'approve' && Date.parse(parsed.data.expires_at) <= Date.now()) {
      return NextResponse.json({ error: 'INVALID_EXPIRATION' }, { status: 400 })
    }
    const { data, error: lookupError } = await ctx.supabase.from('tenant_destructive_requests')
      .select('id').eq('id', requestId).eq('account_id', ctx.accountId).maybeSingle()
    if (lookupError) throw lookupError
    if (!data) return NextResponse.json({ error: 'REQUEST_NOT_FOUND' }, { status: 404 })
    const { error } = await ctx.supabase.rpc('decide_tenant_destructive_request', {
      p_request_id: requestId,
      p_decision: parsed.data.action,
      p_expires_at: parsed.data.action === 'approve' ? parsed.data.expires_at : null,
    })
    if (error) {
      if (error.code === '22023') return NextResponse.json({ error: 'WORKFLOW_CONFLICT' }, { status: 409 })
      throw error
    }
    return NextResponse.json({ updated: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}
