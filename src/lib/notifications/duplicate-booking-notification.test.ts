import { describe, expect, it } from 'vitest'
import {
  duplicateBookingNotificationConversationId,
  parseDuplicateBookingNotification,
} from './duplicate-booking-notification'

describe('duplicate booking notifications', () => {
  it('parses a valid alert and opens the matched conversation as fallback', () => {
    const notification = parseDuplicateBookingNotification(JSON.stringify({
      kind: 'same_request',
      matched_conversation_id: 'conversation-1',
      line_label: 'Línea 2',
      matched_line_label: 'Línea 1',
    }))
    expect(duplicateBookingNotificationConversationId(notification)).toBe('conversation-1')
  })

  it('fails closed on malformed notification JSON', () => {
    expect(parseDuplicateBookingNotification('{invalid')).toEqual({})
    expect(duplicateBookingNotificationConversationId({})).toBeNull()
  })
})
