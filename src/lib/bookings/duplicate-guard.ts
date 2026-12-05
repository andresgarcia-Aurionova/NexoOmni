import type { SupabaseClient } from '@supabase/supabase-js'
import esMessages from '../../../messages/es.json'
import enMessages from '../../../messages/en.json'
import koMessages from '../../../messages/ko.json'

type Locale = 'es' | 'en' | 'ko'
const bookingDuplicateMessages = {
  es: esMessages.BookingDuplicate,
  en: enMessages.BookingDuplicate,
  ko: koMessages.BookingDuplicate,
}

export type BookingSourceType = 'appointment' | 'flow' | 'agendapro' | 'voice'

export type BookingClaimResult =
  | { outcome: 'claimed'; claim_id: string }
  | { outcome: 'owned_pending'; claim_id: string; booking_reference: string | null }
  | { outcome: 'owned_booked'; claim_id: string; booking_reference: string | null }
  | {
      outcome: 'duplicate'
      kind: 'same_request' | 'different_scope'
      event_id: string | null
      matched_claim_id: string | null
      matched_appointment_id: string | null
      matched_conversation_id: string | null
      line_label: string | null
      matched_line_label: string | null
      scope_key: string
      matched_scope_key: string | null
      service_key: string
      matched_service_key: string | null
      matched_title: string | null
      starts_at: string
    }

export type BookingClaimInput = {
  accountId: string
  requestKey: string
  contactId: string
  sourceType: BookingSourceType
  conversationId?: string | null
  lineLabel?: string | null
  scopeKey: string
  serviceKey: string
  title: string
  startsAt: string
  endsAt: string
  createdBy?: string | null
  allowDifferentScope?: boolean
}

export function bookingKey(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120) || 'general'
}

export async function bookingLineContext(
  db: SupabaseClient,
  accountId: string,
  conversationId: string | null | undefined,
): Promise<{ connectorId: string | null; lineLabel: string | null }> {
  if (!conversationId) return { connectorId: null, lineLabel: null }
  const { data: conversation, error } = await db
    .from('conversations')
    .select('connector_id, channel_type')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw error
  if (!conversation?.connector_id) return { connectorId: null, lineLabel: null }
  const { data: connector, error: connectorError } = await db
    .from('omnichannel_connectors')
    .select('id, display_name')
    .eq('id', conversation.connector_id)
    .eq('account_id', accountId)
    .maybeSingle()
  if (connectorError) throw connectorError
  return {
    connectorId: connector?.id ?? conversation.connector_id,
    lineLabel: typeof connector?.display_name === 'string'
      ? connector.display_name.trim() || null
      : null,
  }
}

export async function claimBookingRequest(
  db: SupabaseClient,
  input: BookingClaimInput,
): Promise<BookingClaimResult> {
  const { data, error } = await db.rpc('claim_booking_request', {
    p_account_id: input.accountId,
    p_request_key: input.requestKey,
    p_contact_id: input.contactId,
    p_source_type: input.sourceType,
    p_source_conversation_id: input.conversationId ?? null,
    p_line_label: input.lineLabel ?? null,
    p_scope_key: input.scopeKey,
    p_service_key: input.serviceKey,
    p_title: input.title.slice(0, 240),
    p_starts_at: input.startsAt,
    p_ends_at: input.endsAt,
    p_created_by: input.createdBy ?? null,
    p_allow_different_scope: input.allowDifferentScope === true,
  })
  if (error) throw error
  const result = (Array.isArray(data) ? data[0] : data) as BookingClaimResult | null
  if (!result?.outcome) throw new Error('Booking coordination returned an invalid result.')
  return result
}

export async function completeBookingClaim(
  db: SupabaseClient,
  claimId: string,
  bookingReference: string,
): Promise<void> {
  const { error } = await db.rpc('complete_booking_request', {
    p_claim_id: claimId,
    p_booking_reference: bookingReference,
  })
  if (error) throw error
}

export async function cancelBookingClaim(
  db: SupabaseClient,
  claimId: string | null,
): Promise<void> {
  if (!claimId) return
  const { error } = await db.rpc('cancel_booking_request', { p_claim_id: claimId })
  if (error) throw error
}

export function duplicateBookingQuestion(
  duplicate: Extract<BookingClaimResult, { outcome: 'duplicate' }>,
): string {
  const configured = process.env.NEXT_PUBLIC_APP_LOCALE
  const locale: Locale = configured === 'es' || configured === 'ko' ? configured : 'en'
  const copy = bookingDuplicateMessages[locale]
  if (duplicate.kind === 'different_scope') {
    return copy.askDifferentScope.replace(
      '{title}',
      duplicate.matched_title ?? copy.unknownTitle,
    )
  }
  return copy.askSameRequest
}

