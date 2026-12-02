import { NextResponse } from 'next/server'
import { z } from 'zod'

import { toErrorResponse } from '@/lib/auth/account'
import { requirePlatformOperator } from '@/lib/platform/operator'
import { supportAdminClient } from '@/lib/platform/support-session'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

const accountIdSchema = z.string().uuid()
const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('setup') }).strict(),
  z.object({ action: z.literal('delivered') }).strict(),
  z.object({ action: z.literal('request'), reason: z.string().trim().min(3).max(300) }).strict(),
])

type RouteContext = { params: Promise<{ accountId: string }> }

export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const operator = await requirePlatformOperator()
    const { accountId } = await params
    if (!accountIdSchema.safeParse(accountId).success) {
      return NextResponse.json({ error: 'INVALID_ACCOUNT' }, { status: 400 })
    }

    const db = supportAdminClient()
    const [account, lifecycle, requests] = await Promise.all([
      db.from('accounts').select('id').eq('id', accountId).maybeSingle(),
      db.from('tenant_support_lifecycle').select('state').eq('account_id', accountId).maybeSingle(),
      db.from('tenant_support_requests')
        .select('id, reason, status, created_at, decided_at, expires_at')
        .eq('account_id', accountId)
        .eq('operator_user_id', operator.user.id)
        .eq('access_scope', 'summary')
        .order('created_at', { ascending: false }),
    ])
    if (account.error || lifecycle.error || requests.error) {
      throw account.error ?? lifecycle.error ?? requests.error
    }
    if (!account.data) return NextResponse.json({ error: 'ACCOUNT_NOT_FOUND' }, { status: 404 })

    return NextResponse.json({ state: lifecycle.data?.state ?? 'review', requests: requests.data })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const operator = await requirePlatformOperator()
    const limit = checkRateLimit(`platform:support-workflow:${operator.user.id}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { accountId } = await params
    if (!accountIdSchema.safeParse(accountId).success) {
      return NextResponse.json({ error: 'INVALID_ACCOUNT' }, { status: 400 })
    }

    const body = await request.json().catch(() => null)
    const parsed = actionSchema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ error: 'INVALID_ACTION' }, { status: 400 })

    const db = supportAdminClient()
    const result = parsed.data.action === 'request'
      ? await db.rpc('create_tenant_support_request', {
          p_account_id: accountId,
          p_operator_user_id: operator.user.id,
          p_reason: parsed.data.reason,
        })
      : await db.rpc('set_tenant_support_lifecycle', {
          p_account_id: accountId,
          p_operator_user_id: operator.user.id,
          p_state: parsed.data.action,
        })
    if (result.error) {
      if (result.error.code === '55000') {
        return NextResponse.json({ error: 'IDENTITY_OPERATION_PENDING' }, { status: 409 })
      }
      if (result.error.code === '22023') {
        return NextResponse.json({ error: 'WORKFLOW_CONFLICT' }, { status: 409 })
      }
      throw result.error
    }
    return NextResponse.json(
      parsed.data.action === 'request' ? { request_id: result.data } : { state: result.data },
      { status: parsed.data.action === 'request' ? 201 : 200 },
    )
  } catch (error) {
    return toErrorResponse(error)
  }
}
