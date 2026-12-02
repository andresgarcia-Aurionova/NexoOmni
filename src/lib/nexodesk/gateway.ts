import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { AccountContext } from '@/lib/auth/account'

export function nexodeskGatewayConfig() {
  const secret = process.env.NEXODESK_GATEWAY_KEY
  const address = process.env.NEXODESK_INTERNAL_URL
  const publicAddress = process.env.NEXT_PUBLIC_SITE_URL
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret) || !address || !publicAddress) {
    throw new Error('NexoDesk gateway configuration is incomplete')
  }
  const upstream = new URL(address)
  const publicUrl = new URL(publicAddress)
  if (upstream.username || upstream.password || upstream.search || upstream.hash || upstream.pathname !== '/' ||
      upstream.protocol !== 'https:' || publicUrl.protocol !== 'https:' ||
      publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash || publicUrl.pathname !== '/') {
    throw new Error('NexoDesk gateway requires HTTPS origins without paths or credentials')
  }
  return { upstream: upstream.origin, publicOrigin: publicUrl.origin, key: Buffer.from(secret, 'hex') }
}

export function signNexodeskRequest(
  context: Pick<AccountContext, 'accountId' | 'userId' | 'role'> & { name?: string | null },
  method: string, target: string, body: Buffer, key: Buffer,
) {
  // NexoDesk shows this name as the agent handling tickets; it rejects names over 120 characters.
  const name = context.name?.trim().slice(0, 120)
  const payload = {
    v: 1, accountId: context.accountId, userId: context.userId, role: context.role,
    ...(name ? { name } : {}),
    requestId: randomUUID(), issuedAt: Math.floor(Date.now() / 1000),
    method, target, bodyHash: createHash('sha256').update(body).digest('hex'),
  }
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return {
    'X-Nexodesk-Context': encoded,
    'X-Nexodesk-Signature': createHmac('sha256', key).update(`v1\n${encoded}`).digest('hex'),
  }
}

export function isNexodeskTarget(path: string) {
  return path === '/desk' || path === '/desk/' || path === '/desk/favicon.svg' ||
    /^\/desk\/assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(path) ||
    /^\/desk\/api\/(?:session|tasks|settings|reports|agents|calls|tickets(?:\/bulk|\/[1-9]\d*(?:\/(?:events|notes|messages|reply|merge|suggestions|presence|portal-link|problem|assist|tasks(?:\/[1-9]\d*)?))?)?)$/.test(path) ||
    /^\/desk\/api\/tickets\/[1-9]\d*\/messages\/[1-9]\d*\/resend$/.test(path) ||
    /^\/desk\/api\/(?:problems(?:\/[1-9]\d*)?|changes(?:\/[1-9]\d*(?:\/decision)?)?|catalog(?:\/[1-9]\d*(?:\/request)?)?)$/.test(path) ||
    /^\/desk\/api\/inbox(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:messages|ticket|resolve|reply))?$/.test(path) ||
    /^\/desk\/api\/kb(?:\/[1-9]\d*(?:\/use)?)?$/.test(path)
}

export async function readNexodeskBody(request: Request, maxBytes = 64 * 1024) {
  if (request.method === 'GET') return Buffer.alloc(0)
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return null
  }
  const reader = request.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > maxBytes) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}
