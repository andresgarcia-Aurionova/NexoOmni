import type { SupabaseClient } from '@supabase/supabase-js'
import { getMetaCustomerServiceWindow } from '@/lib/omnichannel/messaging-window'

export type NexodeskTemplate = { name: string; language: string; category: string | null; body: string; params: number }
export type NexodeskTemplateOptions = { templates: NexodeskTemplate[]; sendPath: string | null; windowOpen: boolean }

const SEND_PATHS: Record<string, string> = {
  whatsapp: '/api/whatsapp/send',
  zernio_whatsapp: '/api/omnichannel/zernio/send',
}

/** Highest `{{n}}` placeholder in a WhatsApp template body; Meta requires one value per index. */
export function templateParamCount(body: string | null | undefined) {
  let highest = 0
  for (const match of (body ?? '').matchAll(/\{\{\s*(\d{1,2})\s*\}\}/g)) highest = Math.max(highest, Number(match[1]))
  return highest
}

/**
 * Approved WhatsApp templates the agent can send in this conversation. Queries run with the
 * agent's own session so NexoOmni row-level security decides which conversations are visible.
 */
export async function nexodeskTemplateOptions(db: SupabaseClient, accountId: string, conversationId: string, now = new Date()): Promise<NexodeskTemplateOptions | null> {
  const conversation = await db.from('conversations').select('id, channel_type, connector_id')
    .eq('id', conversationId).eq('account_id', accountId).maybeSingle()
  if (conversation.error) throw conversation.error
  if (!conversation.data) return null
  const sendPath = SEND_PATHS[conversation.data.channel_type as string] ?? null
  if (!sendPath) return { templates: [], sendPath: null, windowOpen: true }
  const connectorId = conversation.data.channel_type === 'zernio_whatsapp' ? conversation.data.connector_id as string | null : null
  if (conversation.data.channel_type === 'zernio_whatsapp' && !connectorId) return { templates: [], sendPath: null, windowOpen: false }
  let query = db.from('message_templates').select('name, language, category, body_text, status')
    .eq('account_id', accountId).in('status', ['APPROVED', 'Approved']).order('name', { ascending: true }).limit(200)
  query = connectorId ? query.eq('connector_id', connectorId) : query.is('connector_id', null)
  const [templates, lastCustomer] = await Promise.all([
    query,
    db.from('messages').select('created_at').eq('conversation_id', conversationId).eq('sender_type', 'customer')
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ])
  if (templates.error) throw templates.error
  if (lastCustomer.error) throw lastCustomer.error
  return {
    templates: (templates.data ?? []).map((row) => ({
      name: String(row.name), language: String(row.language ?? 'es_MX'),
      category: typeof row.category === 'string' ? row.category : null,
      body: typeof row.body_text === 'string' ? row.body_text : '',
      params: templateParamCount(row.body_text as string | null),
    })),
    sendPath,
    windowOpen: getMetaCustomerServiceWindow(lastCustomer.data?.created_at, now).isOpen,
  }
}
