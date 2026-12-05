import { requireApiKey } from '@/lib/auth/api-context'
import { badRequest, fail, forbidden, ok, toApiErrorResponse } from '@/lib/api/v1/respond'
import { getAccountEntitlements } from '@/lib/account/entitlements'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { findLiveCallerCall } from '@/lib/telephony/call-context'
import { findOrCreateReservationContact } from '@/lib/telephony/reservation-contact'
import { reservationPbxPhone } from '@/lib/telephony/reservation-phone'
import { parseReservationWhatsAppPreference, ReservationWhatsAppError } from '@/lib/telephony/reservation-whatsapp'
import { reservationAlertParams, sendReservationAlert } from '@/lib/telephony/reservation-alert'
import { recordReservationMemory } from '@/lib/telephony/reservation-memory'
import {
  ReservationError, ZONE_LABELS, cleanText, parsePartySize, parseReservationWindow, parseRestaurant, reservationMemorySummary, resolveZone,
} from '@/lib/telephony/reservations'
import {
  bookingKey,
  cancelBookingClaim,
  claimBookingRequest,
  completeBookingClaim,
  duplicateBookingQuestion,
} from '@/lib/bookings/duplicate-guard'

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'reservations:write')
    const entitlements = await getAccountEntitlements(ctx.supabase, ctx.accountId)
    if (!entitlements?.features.yeastar_telephony) throw forbidden('Telephony is not enabled for this account')
    const raw = await request.json().catch(() => { throw badRequest('Invalid JSON body') })
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('Expected a JSON object')
    const body = raw as Record<string, unknown>

    let parsed
    try {
      const restaurant = parseRestaurant(body.restaurant)
      parsed = {
        restaurant,
        zone: resolveZone(restaurant, body.zone),
        partySize: parsePartySize(body.party_size),
        window: parseReservationWindow(body.date, body.time),
        occasion: cleanText(body.occasion, 120),
        name: cleanText(body.customer_name, 100),
        callId: cleanText(body.call_id, 120),
        aiExtension: cleanText(body.ai_extension, 20),
        whatsapp: parseReservationWhatsAppPreference(body),
      }
    } catch (error) {
      if (error instanceof ReservationError || error instanceof ReservationWhatsAppError) throw badRequest(error.message)
      throw error
    }
    if (!parsed.name) throw badRequest('customer_name is required')

    // The caller's number comes only from the PBX, never from model-supplied text.
    const call = parsed.callId || parsed.aiExtension
      ? await findLiveCallerCall(ctx.supabase, ctx.accountId, undefined, parsed.callId ?? undefined, parsed.aiExtension ?? undefined).catch((error) => {
        console.error('[telephony/reservations] caller verification failed:', error)
        return null
      })
      : null

    const zone = ZONE_LABELS[parsed.zone]
    const title = `Reservación Restaurante ${parsed.restaurant} · ${parsed.partySize} ${parsed.partySize === 1 ? 'persona' : 'personas'} · ${parsed.name}`
    const auditUserId = await resolveAuditUserId(ctx.supabase, ctx.accountId)
    const callerPhone = call ? reservationPbxPhone(call.phone) : null
    const contact = callerPhone
      ? await findOrCreateReservationContact(ctx.supabase, ctx.accountId, auditUserId, callerPhone, parsed.name)
        .catch((error) => {
          console.error('[telephony/reservations] contact resolution failed:', error)
          throw badRequest('The caller identity could not be resolved safely; review it before registering the reservation.')
        })
      : null
    if (callerPhone && !contact) {
      throw badRequest('The caller identity is ambiguous; review it before registering the reservation.')
    }
    let claimId: string | null = null
    if (contact) {
      const requestKey = parsed.callId
        ? `voice:${parsed.callId}:${parsed.restaurant}:${parsed.window.startsAt}`
        : `voice:${parsed.aiExtension ?? 'unknown'}:${contact.id}:${parsed.restaurant}:${parsed.window.startsAt}`
      const claim = await claimBookingRequest(ctx.supabase, {
        accountId: ctx.accountId,
        requestKey,
        contactId: contact.id,
        sourceType: 'voice',
        scopeKey: bookingKey(`restaurant:${parsed.restaurant}`),
        serviceKey: 'restaurant_reservation',
        title,
        startsAt: parsed.window.startsAt,
        endsAt: parsed.window.endsAt,
        createdBy: auditUserId,
        allowDifferentScope: body.allow_different_scope === true,
      })
      if (claim.outcome === 'duplicate') {
        return fail('duplicate_booking_request', duplicateBookingQuestion(claim), 409)
      }
      if (claim.outcome === 'owned_booked' && claim.booking_reference) {
        const { data: existing, error: lookupError } = await ctx.supabase.from('appointments')
          .select('id,reservation_whatsapp_preference,reservation_whatsapp_phone')
          .eq('id', claim.booking_reference)
          .eq('account_id', ctx.accountId)
          .maybeSingle()
        if (lookupError) throw lookupError
        if (existing && parsed.whatsapp && (
          existing.reservation_whatsapp_preference !== parsed.whatsapp.kind
          || (parsed.whatsapp.kind !== 'caller' && existing.reservation_whatsapp_phone !== parsed.whatsapp.phone)
        )) {
          throw badRequest('Reservation already exists with a different WhatsApp preference; review it before retrying')
        }
        return ok({ saved: true, duplicate: true, appointment_id: claim.booking_reference })
      }
      if (claim.outcome === 'owned_pending') {
        return fail('booking_request_in_progress', 'La misma solicitud todavía se está procesando; revísala antes de intentarlo de nuevo.', 409)
      }
      claimId = claim.claim_id
    }
    const notes = [
      `Restaurante: ${parsed.restaurant}`, `Zona: ${zone}`, `Personas: ${parsed.partySize}`,
      `Ocasión: ${parsed.occasion ?? 'Ninguna'}`, `Nombre: ${parsed.name}`,
      call ? `Teléfono: ${call.phone}` : 'Teléfono: no verificado en la llamada',
      parsed.whatsapp ? `WhatsApp: ${parsed.whatsapp.kind}${parsed.whatsapp.phone ? ` +${parsed.whatsapp.phone}` : ''}` : 'WhatsApp: pendiente de confirmar',
      contact ? null : 'Contacto: pendiente de revisión', 'Origen: recepcionista de IA por teléfono',
    ].filter(Boolean).join('\n')

    const { data: created, error } = await ctx.supabase.from('appointments').insert({
      account_id: ctx.accountId, created_by: auditUserId, assigned_agent_id: auditUserId, title,
      starts_at: parsed.window.startsAt, ends_at: parsed.window.endsAt, contact_id: contact?.id ?? null,
      status: 'confirmed', notes, timezone: 'America/Mexico_City', reservation_restaurant: parsed.restaurant,
      reservation_whatsapp_preference: parsed.whatsapp?.kind ?? 'unavailable',
      reservation_whatsapp_phone: parsed.whatsapp?.kind === 'caller' ? callerPhone : parsed.whatsapp?.phone ?? null,
      reservation_call_id: callerPhone ? call?.callId ?? null : null,
      reservation_call_phone: callerPhone,
      booking_scope_key: bookingKey(`restaurant:${parsed.restaurant}`),
      booking_service_key: 'restaurant_reservation',
    }).select('id').single()
    if (error || !created) {
      await cancelBookingClaim(ctx.supabase, claimId)
      throw error ?? new Error('Reservation insert failed')
    }
    if (claimId) {
      await completeBookingClaim(ctx.supabase, claimId, created.id).catch((claimError) => {
        console.error('[telephony/reservations] could not finalize duplicate guard claim:', claimError)
      })
    }

    await ctx.supabase.from('appointment_audit_log').insert({
      account_id: ctx.accountId, appointment_id: created.id, actor_user_id: auditUserId, source: 'nexoomni', action: 'created',
      after_data: { title, starts_at: parsed.window.startsAt, ends_at: parsed.window.endsAt, status: 'confirmed', channel: 'voice_ai' },
    })
    if (contact) {
      await recordReservationMemory(ctx.supabase, {
        accountId: ctx.accountId, contactId: contact.id, appointmentId: created.id,
        summary: reservationMemorySummary({
          restaurant: parsed.restaurant, zone: parsed.zone, partySize: parsed.partySize,
          startsAt: parsed.window.startsAt, name: parsed.name, occasion: parsed.occasion,
        }),
      }).catch((memoryError) => console.error('[telephony/reservations] memory error:', memoryError))
    }
    const alertedCount = await sendReservationAlert(ctx.supabase, ctx.accountId, reservationAlertParams({
      restaurant: parsed.restaurant, startsAt: parsed.window.startsAt, name: parsed.name, partySize: parsed.partySize,
      zone, occasion: parsed.occasion, phone: callerPhone, contactUnresolved: !contact,
    }))
    return ok({ saved: true, duplicate: false, appointment_id: created.id, notified: alertedCount > 0, notified_count: alertedCount })
  } catch (error) { return toApiErrorResponse(error) }
}
