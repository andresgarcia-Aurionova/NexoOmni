import { z } from 'zod'

import { ForbiddenError } from '@/lib/auth/account'
import { requirePlatformOperator } from '@/lib/platform/operator'
import { supportAdminClient } from '@/lib/platform/support-session'

const sessionSchema = z.object({
  id: z.string().uuid(),
  account_id: z.string().uuid(),
  expires_at: z.iso.datetime({ offset: true }),
  reason: z.string(),
})

export async function getVerifiedFullSupportSession(accountId: string, sessionId: string) {
  const operator = await requirePlatformOperator()
  const db = supportAdminClient()
  const { data, error } = await db.rpc('get_full_support_session', {
    p_session_id: sessionId,
    p_account_id: accountId,
    p_operator_user_id: operator.user.id,
  }).maybeSingle()
  if (error) throw error
  if (!data) return null

  const session = sessionSchema.parse(data)
  if (session.id !== sessionId || session.account_id !== accountId) {
    throw new Error('Full support session identity mismatch')
  }
  if (Date.parse(session.expires_at) <= Date.now()) return null
  return { operator, session }
}

export async function requireFullSupportSession(accountId: string, sessionId: string) {
  const context = await getVerifiedFullSupportSession(accountId, sessionId)
  if (!context) throw new ForbiddenError('SUPPORT_AUTHORIZATION_REQUIRED')
  return context
}
