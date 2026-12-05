export type DuplicateBookingNotification = {
  kind?: 'same_request' | 'different_scope'
  conversation_id?: string | null
  matched_conversation_id?: string | null
  line_label?: string | null
  matched_line_label?: string | null
  scope_key?: string | null
  matched_scope_key?: string | null
  title?: string | null
  matched_title?: string | null
  starts_at?: string | null
}

export function parseDuplicateBookingNotification(body: string | null | undefined): DuplicateBookingNotification {
  if (!body) return {}
  try {
    const parsed = JSON.parse(body) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as DuplicateBookingNotification
      : {}
  } catch {
    return {}
  }
}

export function duplicateBookingNotificationConversationId(
  notification: DuplicateBookingNotification,
): string | null {
  return typeof notification.conversation_id === 'string'
    ? notification.conversation_id
    : typeof notification.matched_conversation_id === 'string'
      ? notification.matched_conversation_id
      : null
}
