export type SubscriptionAccess = {
  status: string
  ends_at: string | null
  grace_days: number | null
}

export function isSubscriptionAccessActive(
  subscription: SubscriptionAccess | null,
  now = Date.now(),
): boolean {
  if (!subscription || (subscription.status !== 'active' && subscription.status !== 'trial')) {
    return false
  }
  if (!subscription.ends_at) return true

  const graceDays = Number.isFinite(subscription.grace_days)
    ? Math.max(0, Number(subscription.grace_days))
    : 0
  return new Date(subscription.ends_at).getTime() + graceDays * 86_400_000 > now
}
