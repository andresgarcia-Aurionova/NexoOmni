import { createClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ email: vi.fn(), text: vi.fn(), entitlements: vi.fn() }))
vi.mock('@/lib/zernio/server', () => ({
  replyToZernioEmailThread: mocks.email,
  sendZernioText: mocks.text,
  replyToZernioComment: vi.fn(),
  replyToZernioReview: vi.fn(),
}))
vi.mock('@/lib/account/entitlements', async (original) => ({
  ...(await original<typeof import('@/lib/account/entitlements')>()),
  getAccountEntitlements: mocks.entitlements,
}))

import { sendOmnichannelText } from './outbound-text'

function setup(channel: string) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname.endsWith('/conversations')) {
      if (init?.method === 'PATCH') return new Response(null, { status: 204 })
      return Response.json({
        id: 'conversation-1', channel_type: channel, connector_id: 'connector-1',
        external_session_id: 'thread-1', social_comment_id: null, social_post_id: null,
      })
    }
    if (url.pathname.endsWith('/omnichannel_connectors')) {
      return Response.json({
        zernio_account_id: 'provider-account-1', status: 'active',
        zernio_metadata: { username: 'mailbox@example.invalid' },
      })
    }
    if (url.pathname.endsWith('/rpc/persist_zernio_outbound_message')) {
      return Response.json({ id: 'local-row-1', message_id: 'zernio:out:connector-1:sent-1' })
    }
    throw new Error(`Unexpected database request: ${url.pathname}`)
  })
  return {
    fetcher,
    db: createClient('https://db.example.invalid', 'test-key', {
      global: { fetch: fetcher }, auth: { persistSession: false, autoRefreshToken: false },
    }),
  }
}

const args = {
  accountId: 'account-1', conversationId: 'conversation-1', text: 'Respuesta ficticia',
  senderType: 'agent' as const, senderId: 'agent-1',
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.entitlements.mockResolvedValue({ features: { channel_email: true, channel_google: true, channel_telegram: true } })
  mocks.email.mockResolvedValue('sent-1')
  mocks.text.mockResolvedValue('sent-1')
})

describe('shared outbound sender used by NexoDesk', () => {
  it.each(['zernio_google', 'zernio_imap'])('replies to %s using the email thread API and persists the agent message', async (channel) => {
    const { db, fetcher } = setup(channel)
    const result = await sendOmnichannelText(db, args)
    expect(mocks.email).toHaveBeenCalledWith('thread-1', 'provider-account-1', args.text, 'mailbox@example.invalid')
    expect(mocks.text).not.toHaveBeenCalled()
    const persisted = fetcher.mock.calls.find(([input]) => String(input).includes('/rpc/persist_zernio_outbound_message'))
    expect(persisted).toBeDefined()
    expect(JSON.parse(String(persisted?.[1]?.body))).toEqual(expect.objectContaining({
      p_conversation_id: 'conversation-1',
      p_internal_id: 'sent-1',
      p_message: expect.objectContaining({ sender_type: 'agent', sender_id: 'agent-1', content_text: args.text }),
    }))
    expect(result.external_message_id).toBe('sent-1')
  })

  it('does not report success or persist a message when the email provider rejects it', async () => {
    const { db, fetcher } = setup('zernio_imap')
    mocks.email.mockRejectedValue(new Error('Mailbox unavailable'))
    await expect(sendOmnichannelText(db, args)).rejects.toThrow('Mailbox unavailable')
    expect(fetcher.mock.calls.some(([input]) => String(input).includes('/rpc/'))).toBe(false)
  })

  it('does not report success when the provider gives no message identifier', async () => {
    const { db } = setup('zernio_imap')
    mocks.email.mockResolvedValue(null)
    await expect(sendOmnichannelText(db, args)).rejects.toThrow('identificador verificable')
  })

  it('keeps chat channels on the generic messaging API', async () => {
    const { db } = setup('zernio_telegram')
    await sendOmnichannelText(db, args)
    expect(mocks.text).toHaveBeenCalledWith('thread-1', 'provider-account-1', args.text)
    expect(mocks.email).not.toHaveBeenCalled()
  })
})
