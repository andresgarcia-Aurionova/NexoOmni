import { NextResponse } from 'next/server'
import { z } from 'zod'

import { toErrorResponse } from '@/lib/auth/account'
import { FULL_TENANT_ACCESS_READY } from '@/lib/platform/full-support-readiness'
import { requirePlatformOperator } from '@/lib/platform/operator'
import { supportAdminClient } from '@/lib/platform/support-session'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

const uuid = z.string().uuid()
const requestSchema = z.object({ reason: z.string().trim().min(3).max(300) }).strict()
const headers = { 'Cache-Control': 'private, no-store' }
type RouteContext = { params: Promise<{ accountId: string }> }

export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const operator = await requirePlatformOperator()
    if (!FULL_TENANT_ACCESS_READY) {
      return NextResponse.json({ error: 'FULL_SUPPORT_UNAVAILABLE' }, { status: 503, headers })
    }
    const { accountId } = await params
    if (!uuid.safeParse(accountId).success) return NextResponse.json({ error: 'INVALID_ACCOUNT' }, { status: 400, headers })
    const db = supportAdminClient()
    const { data, error } = await db.from('tenant_support_requests')
      .select('id, reason, status, created_at, decided_at, expires_at')
      .eq('account_id', accountId)
      .eq('operator_user_id', operator.user.id)
      .eq('access_scope', 'full')
      .order('created_at', { ascending: false })
    if (error) throw error
    return NextResponse.json({ requests: data }, { headers })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const operator = await requirePlatformOperator()
    if (!FULL_TENANT_ACCESS_READY) {
      return NextResponse.json({ error: 'FULL_SUPPORT_UNAVAILABLE' }, { status: 503, headers })
    }
    const limit = checkRateLimit(`platform:full-support-request:${operator.user.id}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { accountId } = await params
    if (!uuid.safeParse(accountId).success) return NextResponse.json({ error: 'INVALID_ACCOUNT' }, { status: 400, headers })
    const parsed = requestSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return NextResponse.json({ error: 'INVALID_REQUEST' }, { status: 400, headers })
    const { data, error } = await supportAdminClient().rpc('create_full_support_request', {
      p_account_id: accountId,
      p_operator_user_id: operator.user.id,
      p_reason: parsed.data.reason,
    })
    if (error) {
      if (error.code === '22023') return NextResponse.json({ error: 'WORKFLOW_CONFLICT' }, { status: 409, headers })
      throw error
    }
    if (!uuid.safeParse(data).success) throw new Error('Invalid full support request response')
    return NextResponse.json({ request_id: data }, { status: 201, headers })
  } catch (error) {
    return toErrorResponse(error)
  }
}
