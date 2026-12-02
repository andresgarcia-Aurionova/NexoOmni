import { z } from 'zod'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { getAccountEntitlements } from '@/lib/account/entitlements'
import { hasMinRole, isAccountRole } from '@/lib/auth/roles'
import { nexodeskGatewayConfig, readNexodeskBody } from '@/lib/nexodesk/gateway'
import { verifyNexodeskReplySignature } from '@/lib/nexodesk/events'
import { OmnichannelSendError, sendOmnichannelText } from '@/lib/omnichannel/outbound-text'
import { SendMessageError, sendMessageToConversation } from '@/lib/whatsapp/send-message'
import { ZernioApiError } from '@/lib/zernio/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const replySchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  userId: z.uuid(),
  conversationId: z.uuid(),
  text: z.string().trim().min(1).max(4096),
}).strict()

const respond = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
})
const failure = (status: number, message: string) => respond({ error: { message } }, status)

/**
 * NexoDesk agents answer customers through this route so the reply leaves from the
 * customer's original channel. Only NexoDesk can sign it (shared gateway key).
 */
export async function POST(request: Request) {
  let config: ReturnType<typeof nexodeskGatewayConfig>
  try {
    config = nexodeskGatewayConfig()
  } catch {
    return failure(503, 'La integración con NexoDesk no está configurada.')
  }
  const body = await readNexodeskBody(request, 8 * 1024)
  if (!body) return failure(400, 'Solicitud no válida.')
  if (!verifyNexodeskReplySignature(request.headers.get('x-nexodesk-signature'), body, config.key)) {
    return failure(401, 'Firma de NexoDesk no válida.')
  }
  let payload: unknown
  try { payload = JSON.parse(body.toString('utf8')) } catch { return failure(400, 'Solicitud no válida.') }
  const parsed = replySchema.safeParse(payload)
  if (!parsed.success) return failure(400, 'Solicitud no válida.')
  const reply = parsed.data
  const db = supabaseAdmin()

  // Single use per signed request: blocks replays inside the signature window.
  const nonce = await db.from('nexodesk_reply_requests').insert({
    id: reply.id, account_id: reply.accountId, user_id: reply.userId, conversation_id: reply.conversationId,
  })
  if (nonce.error?.code === '23505') return failure(409, 'Esta respuesta ya fue procesada.')
  if (nonce.error) {
    console.error('[nexodesk-reply] Could not record request:', nonce.error.code)
    return failure(503, 'NexoOmni no pudo registrar la respuesta.')
  }

  const finish = async (status: 'sent' | 'failed', messageId: string | null, error: string | null) => {
    const { error: updateError } = await db.from('nexodesk_reply_requests')
      .update({ status, message_id: messageId, error, completed_at: new Date().toISOString() }).eq('id', reply.id)
    if (updateError) console.error('[nexodesk-reply] Could not close request:', updateError.code)
  }
  const reject = async (status: number, message: string) => {
    await finish('failed', null, message)
    return failure(status, message)
  }

  try {
    const [access, profile, conversation, entitlements] = await Promise.all([
      db.from('account_nexodesk_access').select('enabled').eq('account_id', reply.accountId).maybeSingle(),
      db.from('profiles').select('account_role, is_active').eq('user_id', reply.userId).eq('account_id', reply.accountId).maybeSingle(),
      db.from('conversations').select('id, channel_type').eq('id', reply.conversationId).eq('account_id', reply.accountId).maybeSingle(),
      getAccountEntitlements(db, reply.accountId),
    ])
    if (access.error) throw access.error
    if (profile.error) throw profile.error
    if (conversation.error) throw conversation.error
    if (access.data?.enabled !== true) return reject(403, 'NexoDesk no está habilitado para esta cuenta.')
    const role: unknown = profile.data?.account_role
    if (profile.data?.is_active !== true || !isAccountRole(role) || !hasMinRole(role, 'agent')) {
      return reject(403, 'Tu usuario no puede responder clientes en NexoOmni.')
    }
    if (!conversation.data) return reject(404, 'La conversación ya no existe en NexoOmni.')

    let messageId: string
    if (conversation.data.channel_type === 'whatsapp') {
      if (!entitlements?.features.channel_whatsapp) return reject(403, 'WhatsApp no está incluido en el plan activo.')
      const sent = await sendMessageToConversation(db, reply.accountId, {
        conversationId: reply.conversationId, messageType: 'text', contentText: reply.text,
      })
      messageId = sent.messageId
      // The WhatsApp core does not stamp the agent; keep activity reports attributed.
      const { error } = await db.from('messages').update({ sender_id: reply.userId }).eq('id', sent.messageId)
      if (error) console.error('[nexodesk-reply] Could not attribute reply:', error.code)
    } else {
      if (conversation.data.channel_type === 'yeastar_live_chat' && !entitlements?.features.yeastar_live_chat) {
        return reject(403, 'Live Chat no está incluido en el plan activo.')
      }
      const sent = await sendOmnichannelText(db, {
        accountId: reply.accountId, conversationId: reply.conversationId, text: reply.text,
        senderType: 'agent', senderId: reply.userId,
      })
      messageId = sent.message_id
    }
    await finish('sent', messageId, null)
    return respond({ data: { messageId } })
  } catch (error) {
    if (error instanceof SendMessageError) return reject(error.status >= 500 ? 502 : error.status, error.message)
    if (error instanceof OmnichannelSendError) return reject(422, error.message)
    if (error instanceof ZernioApiError) {
      console.error('[nexodesk-reply] Connected channel rejected the send:', error.status)
      return reject(502, `El canal conectado rechazó el envío (${error.status}): ${error.message.slice(0, 200)}`)
    }
    console.error('[nexodesk-reply] Send failed:', error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : 'UnknownError')
    return reject(502, 'NexoOmni no pudo enviar la respuesta. Revisa la conversación antes de reintentar.')
  }
}
