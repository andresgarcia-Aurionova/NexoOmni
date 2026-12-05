import { describe, expect, it } from 'vitest'
import { bookingKey, duplicateBookingQuestion } from './duplicate-guard'

describe('booking duplicate guard', () => {
  it('normalizes branch and service keys consistently', () => {
    expect(bookingKey(' Cueva de Lobos ')).toBe('cueva_de_lobos')
    expect(bookingKey('A Dios le Pido')).toBe('a_dios_le_pido')
  })

  it('asks about the existing request without promising a second booking', () => {
    expect(duplicateBookingQuestion({
      outcome: 'duplicate',
      kind: 'same_request',
      event_id: null,
      matched_claim_id: null,
      matched_appointment_id: null,
      matched_conversation_id: null,
      line_label: null,
      matched_line_label: null,
      scope_key: 'cueva_de_lobos',
      matched_scope_key: 'cueva_de_lobos',
      service_key: 'cena',
      matched_service_key: 'cena',
      matched_title: 'Cena en Cueva de Lobos',
      starts_at: '2026-12-05T20:00:00.000Z',
    })).toContain('same request')
  })
})
