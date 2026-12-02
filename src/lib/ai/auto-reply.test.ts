import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AiConfig } from './types'

// Shared, hoisted mock state so the module mocks can close over it.
const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  buildConversationContext: vi.fn(),
  retrieveKnowledge: vi.fn(),
  generateReply: vi.fn(),
  logAiUsage: vi.fn(),
  engineSendText: vi.fn(),
  sendOmnichannelText: vi.fn(),
  state: {
    conv: null as Record<string, unknown> | null,
    autoResponders: [] as { id: string }[],
    humanMessages: 0,
    latestInboundAt: '2026-11-24T16:34:38.366Z',
    pendingMedia: 0,
    claim: true as boolean,
    updatePayload: null as Record<string, unknown> | null,
    rpcCalls: [] as { name: string; args: unknown }[],
  },
}))

vi.mock('./config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('./context', () => ({ buildConversationContext: h.buildConversationContext }))
vi.mock('./knowledge', () => ({ retrieveKnowledge: h.retrieveKnowledge }))
vi.mock('./generate', () => ({ generateReply: h.generateReply }))
vi.mock('./usage', () => ({ logAiUsage: h.logAiUsage }))
vi.mock('@/lib/flows/meta-send', () => ({ engineSendText: h.engineSendText }))
vi.mock('@/lib/omnichannel/outbound-text', () => ({ sendOmnichannelText: h.sendOmnichannelText }))
vi.mock('./admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'automations') {
        // .select().eq().eq().in().limit() → active auto-responders
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.autoResponders, error: null }),
        }
        return chain
      }
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => Promise.resolve({ count: h.state.pendingMedia, error: null }),
          not: () => chain,
          gt: () => Promise.resolve({ count: h.state.humanMessages, error: null }),
        }
        return chain
      }
      // conversations
      const readChain = {
        select: () => readChain,
        eq: () => readChain,
        maybeSingle: () => Promise.resolve({ data: h.state.conv, error: null }),
      }
      return {
        select: readChain.select,
        update: (payload: Record<string, unknown>) => {
          h.state.updatePayload = payload
          return { eq: () => Promise.resolve({ error: null }) }
        },
      }
    },
    rpc: (name: string, args: unknown) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: h.state.claim, error: null })
    },
  }),
}))

import { dispatchInboundToAiReply } from './auto-reply'

const ARGS = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  configOwnerUserId: 'user-1',
}

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    accountId: 'acct-1',
    provider: 'openai',
    model: 'gpt-test',
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 3,
    handoffAgentId: null,
    embeddingsApiKey: null,
    timezone: 'America/Mexico_City',
    ...overrides,
  }
}

beforeEach(() => {
  h.state.conv = {
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
    ai_reply_count: 0,
    last_message_at: h.state.latestInboundAt,
  }
  h.state.autoResponders = []
  h.state.humanMessages = 0
  h.state.pendingMedia = 0
  h.state.claim = true
  h.state.updatePayload = null
  h.state.rpcCalls = []
  h.loadAiConfig.mockResolvedValue(aiConfig())
  h.buildConversationContext.mockResolvedValue([{ role: 'user', content: 'hi' }])
  h.retrieveKnowledge.mockResolvedValue([])
  h.generateReply.mockResolvedValue({
    text: 'Hello!',
    handoff: false,
    handoffQueue: null,
    usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 },
    provider: 'openai',
    model: 'gpt-test',
    latencyMs: 10,
  })
  h.logAiUsage.mockResolvedValue(undefined)
  h.engineSendText.mockResolvedValue({ whatsapp_message_id: 'm1' })
  h.sendOmnichannelText.mockResolvedValue({ external_message_id: 'internal-1', message_id: 'zernio:out:conn:internal-1' })
})

describe('dispatchInboundToAiReply — eligibility gates', () => {
  it('claims a slot and sends on the happy path', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toEqual([
      {
        name: 'claim_ai_reply_slot',
        args: { conversation_id: 'conv-1', max_replies: 3 },
      },
    ])
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
    expect(h.logAiUsage).toHaveBeenCalledWith(expect.anything(), {
      accountId: ARGS.accountId,
      conversationId: ARGS.conversationId,
      mode: 'auto_reply',
      provider: 'openai',
      model: 'gpt-test',
      latencyMs: 10,
      usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 },
    })
  })

  it('sends connected WhatsApp AI replies through its connector, not direct Meta', async () => {
    await dispatchInboundToAiReply({ ...ARGS, channelType: 'zernio_whatsapp' })
    expect(h.sendOmnichannelText).toHaveBeenCalledWith(expect.anything(), {
      accountId: ARGS.accountId, conversationId: ARGS.conversationId,
      text: 'Hello!', senderType: 'bot', aiGenerated: true,
    })
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('only generates and sends on the explicitly selected connected line', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyConnectorId: 'line-a' }))
    h.state.conv = { ...h.state.conv, connector_id: 'line-b' }
    await dispatchInboundToAiReply({ ...ARGS, channelType: 'zernio_whatsapp' })
    h.state.conv = { ...h.state.conv, connector_id: null }
    await dispatchInboundToAiReply({ ...ARGS, channelType: 'zernio_whatsapp' })
    h.state.conv = { ...h.state.conv, connector_id: 'line-a' }
    await dispatchInboundToAiReply({ ...ARGS, channelType: 'whatsapp' })
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendOmnichannelText).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    await dispatchInboundToAiReply({ ...ARGS, channelType: 'zernio_whatsapp' })
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.sendOmnichannelText).toHaveBeenCalledTimes(1)
  })

  it('remains eligible on the next connected inbound after a bot reply', async () => {
    await dispatchInboundToAiReply({ ...ARGS, channelType: 'zernio_whatsapp' })
    h.state.conv = { ...h.state.conv, ai_reply_count: 1 }
    await dispatchInboundToAiReply({ ...ARGS, channelType: 'zernio_whatsapp' })
    expect(h.sendOmnichannelText).toHaveBeenCalledTimes(2)
  })

  it('grounds the reply in retrieved knowledge', async () => {
    h.retrieveKnowledge.mockResolvedValue(['Returns accepted within 30 days.'])
    await dispatchInboundToAiReply(ARGS)
    expect(h.retrieveKnowledge).toHaveBeenCalled()
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain('Returns accepted within 30 days.')
  })

  it('stands down when an active message-level automation exists', async () => {
    h.state.autoResponders = [{ id: 'auto-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('does not send when the atomic slot claim loses the race', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    // It still attempts the claim, but the send is skipped.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when AI is off / not configured', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply is disabled for the account', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('replies on a thread that routing auto-assigned but no human answered', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalled()
  })

  it('skips when a human agent answered after the current inbound', async () => {
    h.state.humanMessages = 1
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('replies after an old human intervention when no agent answered this inbound', async () => {
    h.state.humanMessages = 0
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalled()
  })

  it('skips when auto-reply was disabled on this conversation', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when the per-conversation cap is reached', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 3,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when there is nothing to reply to', async () => {
    h.buildConversationContext.mockResolvedValue([])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('waits for pending media validation before replying', async () => {
    h.state.pendingMedia = 1
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — handoff', () => {
  it('sends a brief handoff acknowledgment before pausing the bot', async () => {
    h.generateReply.mockResolvedValue({
      text: 'Lamento la experiencia. Te comunicaré con una persona.',
      handoff: true,
      handoffQueue: null,
    })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Lamento la experiencia. Te comunicaré con una persona.',
      }),
    )
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.state.updatePayload).toMatchObject({
      ai_autoreply_disabled: true,
    })
  })

  it('disables auto-reply, writes a summary, and does not send on handoff', async () => {
    h.generateReply.mockResolvedValue({ text: '', handoff: true, handoffQueue: null })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload?.ai_handoff_summary).toContain(
      'AI agent handed off',
    )
    // No handoff target configured → conversation left unassigned.
    expect(h.state.updatePayload).not.toHaveProperty('assigned_agent_id')
  })

  it('routes to the configured handoff agent on handoff', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true, handoffQueue: null })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({
      ai_autoreply_disabled: true,
      assigned_agent_id: 'agent-7',
    })
  })

  it('sends an acknowledgement before pausing a critical case', async () => {
    h.state.conv = {
      ...h.state.conv,
      case_level: 'n3',
    }
    h.generateReply.mockResolvedValue({
      text: '',
      handoff: true,
      handoffQueue: null,
    })

    await dispatchInboundToAiReply(ARGS)

    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        text: expect.stringContaining('revisará tu reporte de inmediato'),
        aiGenerated: true,
      }),
    )
    expect(h.state.rpcCalls).toHaveLength(1)
  })
})
