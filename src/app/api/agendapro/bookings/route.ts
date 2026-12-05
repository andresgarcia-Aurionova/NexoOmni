import { NextResponse } from 'next/server'

import { requireAccountModule } from '@/lib/account/modules'
import { toErrorResponse } from '@/lib/auth/account'
import { createAgendaProBooking, listAllAgendaProBookings } from '@/lib/agendapro/server'
import {
  bookingKey,
  claimBookingRequest,
  completeBookingClaim,
  duplicateBookingQuestion,
} from '@/lib/bookings/duplicate-guard'

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireAccountModule('agendapro', 'agent')
    const url = new URL(request.url)
    const contactId = url.searchParams.get('contact_id')
    let clients: number[] | undefined
    if (contactId) {
      const { data: mapped } = await supabase.from('agendapro_clients')
        .select('agendapro_client_id').eq('account_id', accountId).eq('contact_id', contactId).maybeSingle()
      if (mapped?.agendapro_client_id) clients = [Number(mapped.agendapro_client_id)]
    }
    const locationId = url.searchParams.get('location_id')
    const serviceId = url.searchParams.get('service_id')
    const providerId = url.searchParams.get('provider_id')
    // Always the full range, not one page — this route only backs our own
    // calendar views (day/month/list), which need every booking in the
    // range or they silently look emptier than AgendaPro's own calendar.
    const result = await listAllAgendaProBookings(accountId, {
      clients,
      locations: locationId ? [Number(locationId)] : undefined,
      services: serviceId ? [Number(serviceId)] : undefined,
      providers: providerId ? [Number(providerId)] : undefined,
      range_from: url.searchParams.get('range_from') || undefined,
      range_to: url.searchParams.get('range_to') || undefined,
    })
    return NextResponse.json(result)
  } catch (error) { return toErrorResponse(error) }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireAccountModule('agendapro', 'agent')
    const body = await request.json().catch(() => null) as {
      contact_id?: unknown; service_id?: unknown; provider_id?: unknown
      start?: unknown; end?: unknown; price?: unknown; location_id?: unknown
      booking_request_key?: unknown; allow_different_scope?: unknown
    } | null
    const contactId = typeof body?.contact_id === 'string' ? body.contact_id : ''
    const serviceId = Number(body?.service_id)
    const providerId = Number(body?.provider_id)
    const start = typeof body?.start === 'string' ? body.start : ''
    const end = typeof body?.end === 'string' ? body.end : ''
    const locationId = Number(body?.location_id)
    if (!contactId || !serviceId || !providerId || !start || !end) {
      return NextResponse.json({ error: 'Faltan datos obligatorios para crear la reserva.' }, { status: 400 })
    }
    const startsAt = new Date(start)
    const endsAt = new Date(end)
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
      return NextResponse.json({ error: 'La fecha u hora de la reserva no es válida.' }, { status: 400 })
    }

    const { data: contact, error: contactError } = await supabase.from('contacts')
      .select('name, phone, email').eq('id', contactId).eq('account_id', accountId).maybeSingle()
    if (contactError) throw contactError
    if (!contact) return NextResponse.json({ error: 'No se encontró el contacto.' }, { status: 404 })
    const [firstName, ...rest] = (contact.name || 'Cliente').trim().split(/\s+/)

    const requestKey = typeof body?.booking_request_key === 'string' && body.booking_request_key.trim()
      ? body.booking_request_key.trim().slice(0, 240)
      : `agendapro:${crypto.randomUUID()}`
    const claim = await claimBookingRequest(supabase, {
      accountId,
      requestKey,
      contactId,
      sourceType: 'agendapro',
      scopeKey: bookingKey(locationId ? `location:${locationId}` : `provider:${providerId}`),
      serviceKey: bookingKey(`service:${serviceId}`),
      title: `AgendaPro · servicio ${serviceId}`,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      createdBy: userId,
      allowDifferentScope: body?.allow_different_scope === true,
    })
    if (claim.outcome === 'duplicate') {
      return NextResponse.json({
        error: duplicateBookingQuestion(claim),
        code: 'duplicate_booking_request',
        duplicate: claim,
        can_override: claim.kind === 'different_scope',
      }, { status: 409 })
    }
    if (claim.outcome === 'owned_booked' && claim.booking_reference) {
      return NextResponse.json({ booking: { id: claim.booking_reference }, duplicate: true })
    }
    if (claim.outcome === 'owned_pending') {
      return NextResponse.json({
        error: duplicateBookingQuestion({
          outcome: 'duplicate',
          kind: 'same_request',
          event_id: null,
          matched_claim_id: claim.claim_id,
          matched_appointment_id: null,
          matched_conversation_id: null,
          line_label: null,
          matched_line_label: null,
          scope_key: bookingKey(locationId ? `location:${locationId}` : `provider:${providerId}`),
          matched_scope_key: bookingKey(locationId ? `location:${locationId}` : `provider:${providerId}`),
          service_key: bookingKey(`service:${serviceId}`),
          matched_service_key: bookingKey(`service:${serviceId}`),
          matched_title: `AgendaPro · servicio ${serviceId}`,
          starts_at: startsAt.toISOString(),
        }),
        code: 'booking_request_in_progress',
      }, { status: 409 })
    }

    // AgendaPro V1 creates/matches the client inline with the booking —
    // no separate "create client first" step needed, unlike Connect v3.
    let created: { id: number; client?: { id?: number } }
    try {
      created = await createAgendaProBooking(accountId, {
        start, end, service_id: serviceId, provider_id: providerId,
        price: typeof body?.price === 'number' ? body.price : undefined,
        first_name: firstName || 'Cliente',
        last_name: rest.join(' ') || undefined,
        email: contact.email || undefined,
        phone: contact.phone || undefined,
      }) as { id: number; client?: { id?: number } }
    } catch (error) {
      // AgendaPro may have committed even when the client sees a timeout or
      // network error. Keep the claim pending so a retry is reviewed instead
      // of creating a second external reservation.
      throw error
    }
    await completeBookingClaim(supabase, claim.claim_id, String(created.id)).catch((error) => {
      console.error('[agendapro] could not finalize duplicate guard claim:', error)
    })

    if (created.client?.id) {
      await supabase.from('agendapro_clients').upsert({
        account_id: accountId, contact_id: contactId, agendapro_client_id: String(created.client.id), synced_at: new Date().toISOString(),
      }, { onConflict: 'account_id,agendapro_client_id' })
    }
    return NextResponse.json({ booking: created }, { status: 201 })
  } catch (error) { return toErrorResponse(error) }
}

