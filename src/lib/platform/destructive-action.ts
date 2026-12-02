import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'

import { ForbiddenError } from '@/lib/auth/account'

type DestructiveAction = 'wipe_data' | 'delete_contact' | 'delete_account'

export async function executeDestructiveAction(
  db: SupabaseClient,
  args: {
    accountId: string
    operatorUserId: string
    operatorEmail: string | null | undefined
    action: DestructiveAction
    targetContactId?: string
    requestId?: string | null
    reason?: string | null
  },
): Promise<Record<string, unknown>> {
  if (!args.operatorEmail) throw new ForbiddenError('OPERATOR_EMAIL_REQUIRED')
  if (args.requestId && !z.string().uuid().safeParse(args.requestId).success) {
    throw new ForbiddenError('INVALID_OWNER_CONFIRMATION')
  }
  const { data, error } = await db.rpc('execute_tenant_destructive_action', {
    p_account_id: args.accountId,
    p_operator_user_id: args.operatorUserId,
    p_operator_email: args.operatorEmail,
    p_action: args.action,
    p_target_contact_id: args.targetContactId ?? null,
    p_request_id: args.requestId ?? null,
    p_reason: args.reason ?? null,
  })
  if (error) {
    if (error.code === '42501') throw new ForbiddenError('OWNER_CONFIRMATION_REQUIRED')
    if (error.code === '55000') throw new ForbiddenError('IDENTITY_OPERATION_PENDING')
    throw error
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Invalid destructive action result')
  }
  return data as Record<string, unknown>
}
