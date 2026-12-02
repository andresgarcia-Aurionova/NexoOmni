import { createHmac } from 'node:crypto'
import { nexodeskGatewayConfig } from '@/lib/nexodesk/gateway'

export const NEXODESK_PORTAL_PATH = '/desk/integrations/nexoomni/portal'
/** NexoDesk issues 32-byte base64url tokens; anything else never reaches the upstream. */
export const PORTAL_TOKEN = /^[A-Za-z0-9_-]{43}$/

export type PortalTimelineItem = { at: string; label: string }
export type PortalArticle = { id: number; title: string; summary: string; body: string }
export type PortalTicket = {
  code: string; title: string; status: string; statusLabel: string; createdAt: string; updatedAt: string
  solvedAt: string | null; resolution: string | null; assignee: string | null
  timeline: PortalTimelineItem[]; canRate: boolean; rating: number | null
}
export type PortalView = { company: string | null; ticket: PortalTicket; articles: PortalArticle[] }
export type PortalAction =
  | { action: 'view'; token: string }
  | { action: 'search'; token: string; query: string }
  | { action: 'rate'; token: string; score: number; comment?: string }

export function nexodeskPortalKey(key: Buffer) {
  return createHmac('sha256', key).update('nexodesk-portal:v1').digest()
}

export function signPortalBody(raw: string, key: Buffer, now = Date.now()) {
  const t = Math.floor(now / 1000)
  return `t=${t},v1=${createHmac('sha256', nexodeskPortalKey(key)).update(`${t}.${raw}`).digest('hex')}`
}

/** Signed server-to-server call; the customer's browser never talks to NexoDesk directly. */
export async function callNexodeskPortal<T>(payload: PortalAction): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
  if (!PORTAL_TOKEN.test(payload.token)) return { ok: false, status: 404 }
  const config = nexodeskGatewayConfig()
  const raw = JSON.stringify(payload)
  const response = await fetch(`${config.upstream}${NEXODESK_PORTAL_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-NexoOmni-Signature': signPortalBody(raw, config.key) },
    body: raw, cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) return { ok: false, status: response.status }
  const body = await response.json().catch(() => null) as { data?: T } | null
  return body?.data ? { ok: true, data: body.data } : { ok: false, status: 502 }
}
