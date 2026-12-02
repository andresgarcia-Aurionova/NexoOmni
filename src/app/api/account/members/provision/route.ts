import { NextResponse } from 'next/server'
import { z } from 'zod'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supportAdminClient } from '@/lib/platform/support-session'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

const memberSchema = z.object({
  full_name: z.string().trim().min(1).max(120),
  email: z.email().max(320).transform((value) => value.toLowerCase()),
  role: z.enum(['admin', 'supervisor', 'agent', 'viewer']),
}).strict()

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('owner')
    const limit = checkRateLimit(`account:member-provision:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const parsed = memberSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return NextResponse.json({ code: 'INVALID_MEMBER' }, { status: 400 })
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL
    if (!siteUrl) throw new Error('Missing NEXT_PUBLIC_SITE_URL')

    const db = supportAdminClient()
    const { data: account, error: accountError } = await db.from('accounts')
      .select('owner_user_id').eq('id', ctx.accountId).maybeSingle()
    if (accountError) throw accountError
    if (!account || account.owner_user_id !== ctx.userId) {
      return NextResponse.json({ code: 'OWNER_REQUIRED' }, { status: 403 })
    }
    const { data: lifecycle, error: lifecycleError } = await db.from('tenant_support_lifecycle')
      .select('state').eq('account_id', ctx.accountId).maybeSingle()
    if (lifecycleError) throw lifecycleError
    if (lifecycle?.state !== 'delivered') {
      return NextResponse.json({ code: 'ACCOUNT_NOT_DELIVERED' }, { status: 409 })
    }

    let createResult
    try {
      createResult = await db.auth.admin.createUser({
        email: parsed.data.email,
        email_confirm: false,
        user_metadata: { full_name: parsed.data.full_name, platform_provisioned: true },
      })
    } catch (error) {
      console.error('[owner member provisioning] Auth creation result uncertain:', error)
      return NextResponse.json({ code: 'CREATE_UNCERTAIN' }, { status: 502 })
    }
    const { data: created, error: createError } = createResult
    if (createError) {
      if (createError.code === 'email_exists') return NextResponse.json({ code: 'EMAIL_EXISTS' }, { status: 409 })
      console.error('[owner member provisioning] Auth creation failed:', createError)
      return NextResponse.json({ code: 'CREATE_UNCERTAIN' }, { status: 502 })
    }
    if (!created?.user) {
      console.error('[owner member provisioning] Auth creation returned no user')
      return NextResponse.json({ code: 'CREATE_UNCERTAIN' }, { status: 502 })
    }

    let provisionResult
    try {
      provisionResult = await db.rpc('provision_owner_member', {
        p_account_id: ctx.accountId,
        p_actor_user_id: ctx.userId,
        p_member_user_id: created.user.id,
        p_full_name: parsed.data.full_name,
        p_email: parsed.data.email,
        p_role: parsed.data.role,
      })
    } catch (error) {
      console.error('[owner member provisioning] profile result uncertain:', created.user.id, error)
      return NextResponse.json({ code: 'PROVISION_UNCERTAIN' }, { status: 500 })
    }
    const { error: provisionError } = provisionResult
    if (provisionError) {
      if (provisionError.code === '22023' || provisionError.code === '42501') {
        let cleanupResult
        try {
          cleanupResult = await db.auth.admin.deleteUser(created.user.id)
        } catch (error) {
          console.error('[owner member provisioning] Auth cleanup result uncertain:', created.user.id, error)
          return NextResponse.json({ code: 'PROVISION_UNCERTAIN' }, { status: 500 })
        }
        const { error: cleanupError } = cleanupResult
        if (!cleanupError) {
          return NextResponse.json({ code: 'PROVISION_REJECTED' }, { status: 409 })
        }
        console.error('[owner member provisioning] Auth cleanup failed:', created.user.id, cleanupError)
      }
      // A transport failure may hide a committed transaction; never delete the
      // Auth user until a human has verified the resulting profile.
      console.error('[owner member provisioning] profile result uncertain:', created.user.id, provisionError)
      return NextResponse.json({ code: 'PROVISION_UNCERTAIN' }, { status: 500 })
    }

    let inviteResult
    try {
      inviteResult = await db.auth.admin.inviteUserByEmail(parsed.data.email, {
        redirectTo: `${siteUrl.replace(/\/$/, '')}/set-password`,
      })
    } catch (error) {
      console.error('[owner member provisioning] invitation result uncertain:', created.user.id, error)
      return NextResponse.json({ code: 'INVITATION_UNCERTAIN' }, { status: 502 })
    }
    const { data: invitation, error: inviteError } = inviteResult
    if (inviteError || invitation?.user?.id !== created.user.id) {
      console.error('[owner member provisioning] invitation failed or returned a different user:', created.user.id, inviteError)
      return NextResponse.json({ code: 'INVITATION_UNCERTAIN' }, { status: 502 })
    }
    return NextResponse.json({ created: true }, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
