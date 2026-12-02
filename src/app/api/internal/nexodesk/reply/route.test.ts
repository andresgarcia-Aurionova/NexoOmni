import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  insert: vi.fn(), tables: {} as Record<string, unknown>, entitlements: vi.fn(),
  whatsapp: vi.fn(), omnichannel: vi.fn(), updates: [] as unknown[],
}))
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const query = {
        insert: mocks.insert,
        select: () => query, eq: () => query,
        update: (values: unknown) => { mocks.updates.push({ table, values }); return { eq: async () => ({ error: null }) } },
        maybeSingle: async () => ({ data: mocks.tables[table] ?? null, error: null }),
      }
      return query
    },
  }),
}))
vi.mock('@/lib/account/entitlements', () => ({ getAccountEntitlements: mocks.entitlements }))
vi.mock('@/lib/whatsapp/send-message', async (original) => ({
  ...(await original<typeof import('@/lib/whatsapp/send-message')>()), sendMessageToConversation: mocks.whatsapp,
}))
vi.mock('@/lib/omnichannel/outbound-text', async (original) => ({
  ...(await original<typeof import('@/lib/omnichannel/outbound-text')>()), sendOmnichannelText: mocks.omnichannel,
}))
import { SendMessageError } from '@/lib/whatsapp/send-message'
import { ZernioApiError } from '@/lib/zernio/server'
import { POST } from './route'

const gatewayKey = Buffer.from('19'.repeat(32), 'hex')
const replyKey = createHmac('sha256', gatewayKey).update('nexodesk-reply:v1').digest()
const accountId = '11111111-1111-4111-8111-111111111111'
const userId = '22222222-2222-4222-8222-222222222222'
const conversationId = '33333333-3333-4333-8333-333333333333'
const reply = { id: '44444444-4444-4444-8444-444444444444', accountId, userId, conversationId, text: 'Hola, ya revisamos tu caso.' }

function request(body: unknown = reply, key = replyKey) {
  const raw = JSON.stringify(body)
  const t = Math.floor(Date.now() / 1000)
  const v1 = createHmac('sha256', key).update(`${t}.${raw}`).digest('hex')
  return new Request('https://suite.example.invalid/api/internal/nexodesk/reply', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NexoDesk-Signature': `t=${t},v1=${v1}` }, body: raw,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.updates.length = 0
  vi.stubEnv('NEXODESK_GATEWAY_KEY', '19'.repeat(32))
  vi.stubEnv('NEXODESK_INTERNAL_URL', 'https://desk-private.example.invalid')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://suite.example.invalid')
  mocks.insert.mockResolvedValue({ error: null })
  mocks.tables = {
    account_nexodesk_access: { enabled: true },
    profiles: { account_role: 'agent', is_active: true },
    conversations: { id: conversationId, channel_type: 'whatsapp' },
  }
  mocks.entitlements.mockResolvedValue({ features: { channel_whatsapp: true, yeastar_live_chat: true } })
  mocks.whatsapp.mockResolvedValue({ messageId: 'msg-1', whatsappMessageId: 'wamid.1' })
  mocks.omnichannel.mockResolvedValue({ message_id: 'zernio:out:1', external_message_id: 'x' })
})
afterEach(() => vi.unstubAllEnvs())

describe('NexoDesk reply bridge', () => {
  it('sends native WhatsApp replies through the shared core and attributes the agent', async () => {
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { messageId: 'msg-1' } })
    expect(mocks.whatsapp).toHaveBeenCalledWith(expect.anything(), accountId, { conversationId, messageType: 'text', contentText: reply.text })
    expect(mocks.updates).toContainEqual({ table: 'messages', values: { sender_id: userId } })
  })
  it('routes other channels as a human agent reply', async () => {
    mocks.tables.conversations = { id: conversationId, channel_type: 'zernio_imap' }
    expect((await POST(request())).status).toBe(200)
    expect(mocks.omnichannel).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ senderType: 'agent', senderId: userId, text: reply.text }))
    expect(mocks.whatsapp).not.toHaveBeenCalled()
  })
  it('rejects unsigned, forged and replayed requests before sending', async () => {
    expect((await POST(request(reply, Buffer.from('20'.repeat(32), 'hex')))).status).toBe(401)
    expect(mocks.insert).not.toHaveBeenCalled()
    mocks.insert.mockResolvedValue({ error: { code: '23505' } })
    expect((await POST(request())).status).toBe(409)
    expect(mocks.whatsapp).not.toHaveBeenCalled()
  })
  it.each([
    ['NexoDesk disabled', () => { mocks.tables.account_nexodesk_access = { enabled: false } }, 403],
    ['viewer role', () => { mocks.tables.profiles = { account_role: 'viewer', is_active: true } }, 403],
    ['inactive member', () => { mocks.tables.profiles = { account_role: 'admin', is_active: false } }, 403],
    ['foreign conversation', () => { mocks.tables.conversations = null }, 404],
    ['channel not in plan', () => { mocks.entitlements.mockResolvedValue({ features: {} }) }, 403],
  ])('does not send when %s', async (_name, arrange, status) => {
    arrange()
    expect((await POST(request())).status).toBe(status)
    expect(mocks.whatsapp).not.toHaveBeenCalled()
    expect(mocks.updates).toContainEqual({ table: 'nexodesk_reply_requests', values: expect.objectContaining({ status: 'failed' }) })
  })
  it('passes channel errors back to NexoDesk in its error envelope', async () => {
    mocks.whatsapp.mockRejectedValue(new SendMessageError('meta_messaging_window_closed', 'La ventana de 24 h está cerrada.', 409))
    const response = await POST(request())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: { message: 'La ventana de 24 h está cerrada.' } })
  })
  it('explains connected-channel rejections instead of a bare 502', async () => {
    mocks.tables.conversations = { id: conversationId, channel_type: 'zernio_imap' }
    mocks.omnichannel.mockRejectedValue(new ZernioApiError('Mailbox unavailable', 503, null))
    const response = await POST(request())
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: { message: 'El canal conectado rechazó el envío (503): Mailbox unavailable' } })
  })
  it('rejects extra fields so callers cannot smuggle identity', async () => {
    expect((await POST(request({ ...reply, role: 'owner' }))).status).toBe(400)
  })
})
