import { getCurrentAccount, ForbiddenError } from '@/lib/auth/account'
import { isSubscriptionAccessActive } from '@/lib/account/subscription-access'

/** Rechecked without caching on every forwarded request, including assets. */
export async function getNexodeskAccess() {
  const context = await getCurrentAccount()
  const [profile, subscription, access] = await Promise.all([
    context.supabase.from('profiles').select('is_active, full_name').eq('user_id', context.userId).eq('account_id', context.accountId).maybeSingle(),
    context.supabase.from('account_subscriptions').select('status, ends_at, grace_days').eq('account_id', context.accountId).maybeSingle(),
    context.supabase.from('account_nexodesk_access').select('enabled').eq('account_id', context.accountId).maybeSingle(),
  ])
  if (profile.error) throw profile.error
  if (subscription.error) throw subscription.error
  if (access.error) throw access.error
  const enabled = profile.data?.is_active === true &&
    isSubscriptionAccessActive(subscription.data) && access.data?.enabled === true
  const name = typeof profile.data?.full_name === 'string' ? profile.data.full_name : null
  return { ...context, enabled, name }
}

export async function requireNexodeskAccess() {
  const context = await getNexodeskAccess()
  if (!context.enabled) throw new ForbiddenError('NexoDesk is not enabled for this account.')
  return context
}
