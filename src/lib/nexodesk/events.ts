import { createHmac, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { encrypt } from '@/lib/whatsapp/encryption'
import { nexodeskGatewayConfig } from '@/lib/nexodesk/gateway'

/** Events NexoDesk needs to create tickets, keep threads complete and show delivery/read receipts. */
export const NEXODESK_EVENTS = ['message.received', 'message.sent', 'message.status_updated'] as const
export const NEXODESK_EVENTS_PATH = '/desk/integrations/nexoomni/events'

/** Per-account signing secret; NexoDesk derives the same value from the shared gateway key. */
export function nexodeskEventSecret(key: Buffer, accountId: string) {
  return `whsec_${createHmac('sha256', key).update(`nexoomni-events:v1:${accountId.toLowerCase()}`).digest('hex')}`
}

export function nexodeskReplyKey(key: Buffer) {
  return createHmac('sha256', key).update('nexodesk-reply:v1').digest()
}

/** Verifies `X-NexoDesk-Signature: t=<unix>,v1=<hex>` over `${t}.${rawBody}`. */
export function verifyNexodeskReplySignature(header: string | null, body: Buffer, key: Buffer, now = Date.now(), toleranceSeconds = 60) {
  if (!header || header.length > 300) return false
  const parts = new Map<string, string[]>()
  for (const item of header.split(',')) {
    const index = item.indexOf('=')
    if (index < 1) continue
    const name = item.slice(0, index).trim()
    parts.set(name, [...(parts.get(name) ?? []), item.slice(index + 1).trim().toLowerCase()])
  }
  const timestamp = Number(parts.get('t')?.[0])
  if (!Number.isSafeInteger(timestamp) || Math.abs(Math.floor(now / 1000) - timestamp) > toleranceSeconds) return false
  const expected = createHmac('sha256', nexodeskReplyKey(key))
    .update(Buffer.concat([Buffer.from(`${timestamp}.`), body])).digest()
  return (parts.get('v1') ?? []).some((candidate) =>
    /^[a-f0-9]{64}$/.test(candidate) && timingSafeEqual(expected, Buffer.from(candidate, 'hex')))
}

/**
 * Keeps the managed NexoDesk webhook endpoint in sync with the platform toggle.
 * Disabling never needs the gateway configuration, so access can always be cut.
 */
export async function ensureNexodeskEndpoint(admin: SupabaseClient, accountId: string, enabled: boolean) {
  const existing = await admin.from('webhook_endpoints').select('id')
    .eq('account_id', accountId).eq('integration_type', 'nexodesk').maybeSingle()
  if (existing.error) throw existing.error
  if (!enabled) {
    if (!existing.data) return { events: 'disabled' as const }
    const { error } = await admin.from('webhook_endpoints').update({ is_active: false }).eq('id', existing.data.id)
    if (error) throw error
    return { events: 'disabled' as const }
  }
  const config = nexodeskGatewayConfig()
  const values = {
    url: `${config.upstream}${NEXODESK_EVENTS_PATH}`,
    secret: encrypt(nexodeskEventSecret(config.key, accountId)),
    events: [...NEXODESK_EVENTS],
    is_active: true,
    failure_count: 0,
  }
  const { error } = existing.data
    ? await admin.from('webhook_endpoints').update(values).eq('id', existing.data.id)
    : await admin.from('webhook_endpoints').insert({ ...values, name: 'NexoDesk', account_id: accountId, integration_type: 'nexodesk' })
  if (error) throw error
  return { events: 'active' as const }
}
