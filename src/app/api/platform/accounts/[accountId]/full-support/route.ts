import { NextResponse } from 'next/server'
import { z } from 'zod'

import { toErrorResponse } from '@/lib/auth/account'
import { requirePlatformOperator } from '@/lib/platform/operator'
import { getVerifiedFullSupportSession } from '@/lib/platform/full-support-session'
import { supportAdminClient } from '@/lib/platform/support-session'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

const uuid = z.string().uuid()
const startSchema = z.object({
  request_id: uuid.nullable(),
  reason: z.string().trim().min(3).max(300),
  minutes: z.number().int().min(5).max(480),
}).strict()
const endSchema = z.object({ session_id: uuid }).strict()
const privateHeaders = { 'Cache-Control': 'private, no-store' }

function conflict(code: string | undefined) {
  if (code === '42501') return NextResponse.json({ error: 'SUPPORT_AUTHORIZATION_REQUIRED' }, { status: 403, headers: privateHeaders })
  if (code === '22023') return NextResponse.json({ error: 'SUPPORT_SESSION_CONFLICT' }, { status: 409, headers: privateHeaders })
  return null
}

export async function GET(request: Request, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    const { accountId } = await params
    const sessionId = uuid.safeParse(new URL(request.url).searchParams.get('session_id'))
    if (!uuid.safeParse(accountId).success || !sessionId.success) {
      return NextResponse.json({ error: 'INVALID_SESSION' }, { status: 400, headers: privateHeaders })
    }

    const context = await getVerifiedFullSupportSession(accountId, sessionId.data)
    return NextResponse.json({ session: context?.session ?? null }, { headers: privateHeaders })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    const operator = await requirePlatformOperator()
    const limit = checkRateLimit(`platform:full-support-start:${operator.user.id}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { accountId } = await params
    if (!uuid.safeParse(accountId).success) {
      return NextResponse.json({ error: 'INVALID_ACCOUNT' }, { status: 400, headers: privateHeaders })
    }
    const body = await request.json().catch(() => null)
    const parsed = startSchema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ error: 'INVALID_SESSION' }, { status: 400, headers: privateHeaders })

    const db = supportAdminClient()
    const { data, error } = await db.rpc('open_full_support_session', {
      p_account_id: accountId,
      p_operator_user_id: operator.user.id,
      p_request_id: parsed.data.request_id,
      p_reason: parsed.data.reason,
      p_minutes: parsed.data.minutes,
    })
    if (error) {
      const response = conflict(error.code)
      if (response) return response
      throw error
    }
    if (!uuid.safeParse(data).success) throw new Error('Invalid full support session response')
    return NextResponse.json({ session_id: data }, { status: 201, headers: privateHeaders })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    const operator = await requirePlatformOperator()
    const { accountId } = await params
    if (!uuid.safeParse(accountId).success) {
      return NextResponse.json({ error: 'INVALID_ACCOUNT' }, { status: 400, headers: privateHeaders })
    }
    const body = await request.json().catch(() => null)
    const parsed = endSchema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ error: 'INVALID_SESSION' }, { status: 400, headers: privateHeaders })

    const db = supportAdminClient()
    const { error } = await db.rpc('close_full_support_session', {
      p_session_id: parsed.data.session_id,
      p_account_id: accountId,
      p_operator_user_id: operator.user.id,
    })
    if (error) {
      const response = conflict(error.code)
      if (response) return response
      throw error
    }
    return NextResponse.json({ closed: true }, { headers: privateHeaders })
  } catch (error) {
    return toErrorResponse(error)
  }
}
