import { createClient } from '@supabase/supabase-js'

/** Origins the embedded NexPhone needs (HTTPS API and WSS registration) for the account's own PBX. */
export function pbxConnectSources(pbxUrl: unknown) {
  if (typeof pbxUrl !== 'string' || !pbxUrl) return []
  try {
    const url = new URL(pbxUrl)
    if (url.protocol !== 'https:' || url.username || url.password) return []
    return [url.origin, `wss://${url.host}`]
  } catch {
    return []
  }
}

export function withConnectSources(policy: string, sources: string[]) {
  if (sources.length === 0) return policy
  return policy.split(';').map((directive) => {
    const value = directive.trim()
    return /^connect-src(?:\s|$)/i.test(value) ? `${value} ${sources.join(' ')}` : value
  }).filter(Boolean).join('; ')
}

export async function accountPbxConnectSources(accountId: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return []
  const { data, error } = await createClient(url, key, { auth: { persistSession: false } })
    .from('telephony_configs').select('pbx_url').eq('account_id', accountId).eq('provider', 'yeastar').maybeSingle()
  if (error) throw error
  return pbxConnectSources(data?.pbx_url)
}
