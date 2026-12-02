import type { SupabaseClient } from '@supabase/supabase-js'

import { dispatchInboundAutomations } from '@/lib/automations/inbound'
import { dispatchWithBusinessHours } from '@/lib/business-hours/dispatch'
import { deferredFirstInbound, getClosure, sendClosureNotice } from '@/lib/business-hours/inbound'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import type { ChannelType } from '@/types'

import { dispatchInboundToAiReply } from './auto-reply'

type Db = SupabaseClient

type AnalyzedMessage = {
  content_text: string | null
  media_transcript: string | null
  media_description: string | null
  message_id: string | null
  created_at: string
}

export type AnalyzedMediaDispatchArgs = {
  accountId: string
  conversationId: string
  contactId: string
  configOwnerUserId: string
  channelType: ChannelType
  messageId: string
}

const EMPTY_MEDIA_TEXT = new Set([
  '[Mensaje sin texto]',
  '[Archivo enviado desde Yeastar Live Chat]',
])

function usableText(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed || EMPTY_MEDIA_TEXT.has(trimmed)) return null
  return trimmed
}

export function analyzedMediaMessageText(message: {
  content_text: string | null
  media_transcript: string | null
  media_description: string | null
}): string | null {
  const caption = usableText(message.content_text)
  const transcript = usableText(message.media_transcript)
  if (transcript) return transcript

  const description = usableText(message.media_description)
  if (!description) return caption
  return [caption, `[Imagen recibida: ${description}]`].filter(Boolean).join('\n')
}

export async function isInboundMediaAnalysisPending(
  db: Db,
  messageId: string,
): Promise<boolean> {
  const { count, error } = await db
    .from('ai_media_analysis_jobs')
    .select('id', { count: 'exact', head: true })
    .eq('message_id', messageId)
    .in('status', ['queued', 'processing'])

  if (error) {
    console.error(
      '[ai media] could not determine pending inbound media analysis:',
      error.message,
    )
    return true
  }
  return (count ?? 0) > 0
}

export async function dispatchAnalyzedMediaInbound(
  db: Db,
  args: AnalyzedMediaDispatchArgs,
): Promise<boolean> {
  const { data: message, error } = await db
    .from('messages')
    .select(
      'content_text, media_transcript, media_description, message_id, created_at',
    )
    .eq('id', args.messageId)
    .eq('conversation_id', args.conversationId)
    .maybeSingle()

  if (error) {
    console.error('[ai media] could not load analyzed inbound media:', error.message)
    return false
  }
  if (!message) return false

  const row = message as AnalyzedMessage
  const inboundText = analyzedMediaMessageText(row)
  if (!inboundText) return false

  const { count: priorCustomerMessages, error: priorError } = await db
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', args.conversationId)
    .eq('sender_type', 'customer')
    .lt('created_at', row.created_at)
  if (priorError) {
    console.error(
      '[ai media] could not determine whether the analyzed message starts the conversation:',
      priorError.message,
    )
  }
  const isFirstInboundMessage =
    priorError ? false : (priorCustomerMessages ?? 0) === 0
  const { data: conversation, error: conversationError } = await db
    .from('conversations')
    .select('connector_id')
    .eq('id', args.conversationId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  if (conversationError) {
    console.error(
      '[ai media] could not load analyzed media connection:',
      conversationError.message,
    )
  }

  try {
    if (args.channelType === 'zernio_whatsapp' && conversation?.connector_id) {
      const connectorId = conversation.connector_id as string
      const closure = await getClosure(
        db,
        args.accountId,
        connectorId,
        new Date(),
      )
      const deferred =
        !closure
        && await deferredFirstInbound(
          db,
          args.accountId,
          args.conversationId,
          false,
        )
      await dispatchWithBusinessHours({
        closed: closure !== null,
        runFlow: async (allowNewRuns) => {
          const result = await dispatchInboundToFlows({
            accountId: args.accountId,
            userId: args.configOwnerUserId,
            contactId: args.contactId,
            conversationId: args.conversationId,
            channelType: args.channelType,
            message: {
              kind: 'text',
              text: inboundText,
              meta_message_id:
                row.message_id ?? `media-analysis:${args.messageId}`,
            },
            isFirstInboundMessage: isFirstInboundMessage || deferred,
            allowNewRuns,
          })
          if (deferred && result.consumed) {
            await deferredFirstInbound(
              db,
              args.accountId,
              args.conversationId,
              true,
            )
          }
          return result.consumed
        },
        sendNotice: async () => {
          if (!closure) throw new Error('Missing closure configuration')
          await sendClosureNotice(db, {
            accountId: args.accountId,
            connectorId,
            conversationId: args.conversationId,
            periodStart: closure.periodStart,
            message: closure.message,
            isFirstInboundMessage,
          })
        },
        runOtherResponders: async (flowConsumed) => {
          const { contentAutomationRan } = await dispatchInboundAutomations({
            accountId: args.accountId,
            contactId: args.contactId,
            conversationId: args.conversationId,
            channelType: args.channelType,
            messageText: inboundText,
            isFirstInboundMessage: false,
            flowConsumed,
          })
          if (!flowConsumed) {
            await dispatchInboundToAiReply({
              accountId: args.accountId,
              conversationId: args.conversationId,
              contactId: args.contactId,
              configOwnerUserId: args.configOwnerUserId,
              channelType: args.channelType,
              automationReplied: contentAutomationRan,
            })
          }
        },
        runAfterHoursResponder: async (flowConsumed) => {
          if (flowConsumed) return false
          return dispatchInboundToAiReply({
            accountId: args.accountId,
            conversationId: args.conversationId,
            contactId: args.contactId,
            configOwnerUserId: args.configOwnerUserId,
            channelType: args.channelType,
            automationReplied: false,
          })
        },
      })
      return true
    }

    const { consumed: flowConsumed } = await dispatchInboundToFlows({
      accountId: args.accountId,
      userId: args.configOwnerUserId,
      contactId: args.contactId,
      conversationId: args.conversationId,
      channelType: args.channelType,
      message: {
        kind: 'text',
        text: inboundText,
        meta_message_id:
          row.message_id ?? `media-analysis:${args.messageId}`,
      },
      isFirstInboundMessage,
    })
    const { contentAutomationRan } = await dispatchInboundAutomations({
      accountId: args.accountId,
      contactId: args.contactId,
      conversationId: args.conversationId,
      channelType: args.channelType,
      messageText: inboundText,
      // Relationship triggers were dispatched by the webhook while this
      // media message was still waiting for analysis.
      isFirstInboundMessage: false,
      flowConsumed,
    })
    if (!flowConsumed) {
      await dispatchInboundToAiReply({
        accountId: args.accountId,
        conversationId: args.conversationId,
        contactId: args.contactId,
        configOwnerUserId: args.configOwnerUserId,
        channelType: args.channelType,
        automationReplied: contentAutomationRan,
      })
    }
    return true
  } catch (error) {
    console.error('[ai media] analyzed inbound dispatch failed:', error)
    return false
  }
}
