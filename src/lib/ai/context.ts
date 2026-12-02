import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { aiContextMessageLimit } from './defaults'

interface DbMessage {
  sender_type: 'customer' | 'agent' | 'bot'
  content_text: string | null
  media_transcript: string | null
  media_description: string | null
}

const EMPTY_MEDIA_TEXT = new Set([
  '[Mensaje sin texto]',
  '[Archivo enviado desde Yeastar Live Chat]',
])

/**
 * Fetch the last N text messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`. Non-text messages (media,
 * templates, interactive) are excluded — they carry no text to model.
 *
 * Ordered oldest-first (chronological) so the transcript reads
 * naturally and the most recent customer message lands last.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit(),
): Promise<ChatMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_text, media_transcript, media_description')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const rows = ((data ?? []) as DbMessage[]).reverse()
  return rows
    .map((m) => {
      const pieces: string[] = []
      const text = m.content_text?.trim()
      if (text && !EMPTY_MEDIA_TEXT.has(text)) pieces.push(text)
      if (m.media_transcript?.trim()) {
        pieces.push(`[Nota de voz transcrita: ${m.media_transcript.trim()}]`)
      }
      if (m.media_description?.trim()) {
        pieces.push(`[Imagen recibida: ${m.media_description.trim()}]`)
      }
      return pieces.length > 0
        ? {
            role: m.sender_type === 'customer'
              ? ('user' as const)
              : ('assistant' as const),
            content: pieces.join('\n'),
          }
        : null
    })
    .filter((message): message is ChatMessage => !!message)
}
