import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'

import { toErrorResponse } from '@/lib/auth/account'
import { requirePlatformOperator } from '@/lib/platform/operator'
import { executeDestructiveAction } from '@/lib/platform/destructive-action'
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit'

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Missing Supabase server configuration')
  return createAdminClient(url, key, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } })
}

/**
 * DELETE /api/platform/accounts/[accountId]/contacts/[contactId]  (platform operator)
 *
 * The only path that truly destroys a contact — and with it, by FK cascade,
 * its conversations and messages. Inside a tenant the product only archives
 * (`deleted_at`), so an agent or admin can never wipe a customer's history.
 *
 * Requires the contact to be archived first: destroying live data must be a
 * deliberate second step, not a slip.
 */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ accountId: string; contactId: string }> },
) {
  try {
    const operator = await requirePlatformOperator()
    const limit = checkRateLimit(`platform:contact-delete:${operator.user.id}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { accountId, contactId } = await params
    const reason = new URL(request.url).searchParams.get('reason')?.trim().slice(0, 300) || null

    const result = await executeDestructiveAction(adminClient(), {
      accountId,
      operatorUserId: operator.user.id,
      operatorEmail: operator.user.email,
      action: 'delete_contact',
      targetContactId: contactId,
      requestId: new URL(request.url).searchParams.get('approval'),
      reason,
    })
    return NextResponse.json(result)
  } catch (error) {
    return toErrorResponse(error)
  }
}
