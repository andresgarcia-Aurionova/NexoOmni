import type { SupabaseClient } from '@supabase/supabase-js'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'

export interface AgentMessageSent {
  conversationId: string
  /** Stable id of the persisted message; receivers deduplicate on it. */
  messageId: string
  channelType: string
  text: string | null
  contentType?: string
  /** Template sends carry no free text; the name keeps the thread readable downstream. */
  templateName?: string | null
  senderId: string
}

/**
 * Emits `message.sent` after an agent replies from the NexoOmni inbox, so
 * subscribers (NexoDesk among them) keep the full thread. Never throws.
 */
export async function dispatchAgentMessageSent(db: SupabaseClient, accountId: string, message: AgentMessageSent) {
  let senderName: string | null = null
  try {
    const { data } = await db.from('profiles').select('full_name')
      .eq('user_id', message.senderId).eq('account_id', accountId).maybeSingle()
    senderName = typeof data?.full_name === 'string' ? data.full_name.slice(0, 200) : null
  } catch {
    // The event is still useful without the agent's display name.
  }
  await dispatchWebhookEvent(db, accountId, 'message.sent', {
    conversation_id: message.conversationId,
    message_id: message.messageId,
    channel_type: message.channelType,
    content_type: message.contentType ?? 'text',
    text: message.text
      ?? (message.contentType === 'template' && message.templateName ? `Plantilla «${message.templateName}» enviada` : null),
    sender_type: 'agent',
    sender_id: message.senderId,
    sender_name: senderName,
  })
}
