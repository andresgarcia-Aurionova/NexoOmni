import { NextResponse } from 'next/server'
import { z } from 'zod'

import { toErrorResponse } from '@/lib/auth/account'
import { requirePlatformOperator } from '@/lib/platform/operator'
import { supportAdminClient } from '@/lib/platform/support-session'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

const uuid = z.string().uuid()
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('wipe_data'), reason: z.string().trim().min(3).max(300) }).strict(),
  z.object({ action: z.literal('delete_account'), reason: z.string().trim().min(3).max(300) }).strict(),
  z.object({ action: z.literal('delete_contact'), target_contact_id: uuid, reason: z.string().trim().min(3).max(300) }).strict(),
])
type Context = { params: Promise<{ accountId: string }> }

export async function GET(_request: Request, { params }: Context) {
  try {
    const operator = await requirePlatformOperator()
    const { accountId } = await params
    if (!uuid.safeParse(accountId).success) return NextResponse.json({ error: 'INVALID_ACCOUNT' }, { status: 400 })
    const { data, error } = await supportAdminClient().from('tenant_destructive_requests')
      .select('id, action, target_contact_id, reason, status, expires_at, created_at')
      .eq('account_id', accountId).eq('operator_user_id', operator.user.id)
      .order('created_at', { ascending: false })
    if (error) throw error
    return NextResponse.json({ requests: data }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const operator = await requirePlatformOperator()
    const limit = checkRateLimit(`platform:destructive-request:${operator.user.id}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { accountId } = await params
    const body = await request.json().catch(() => null)
    const parsed = schema.safeParse(body)
    if (!uuid.safeParse(accountId).success || !parsed.success) {
      return NextResponse.json({ error: 'INVALID_ACTION' }, { status: 400 })
    }
    const { data, error } = await supportAdminClient().rpc('create_tenant_destructive_request', {
      p_account_id: accountId,
      p_operator_user_id: operator.user.id,
      p_action: parsed.data.action,
      p_target_contact_id: parsed.data.action === 'delete_contact' ? parsed.data.target_contact_id : null,
      p_reason: parsed.data.reason,
    })
    if (error) {
      if (error.code === '22023') return NextResponse.json({ error: 'WORKFLOW_CONFLICT' }, { status: 409 })
      throw error
    }
    return NextResponse.json({ request_id: data }, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
