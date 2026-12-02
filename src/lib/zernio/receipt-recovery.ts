/**
 * Zernio inbound events are acknowledged with 200 before they are handled
 * (`after()`), so Zernio never redelivers them. If the process dies mid-way
 * (deploy, restart, crash) the receipt stays `processing` forever and the
 * customer's message is silently lost. These rules decide when such a
 * receipt may be handled again from its stored payload.
 */

/** A healthy run finishes well within this; older `processing` rows were abandoned. */
export const STALE_RECEIPT_MS = 3 * 60_000
/** Replaying older events could fire bots/AI replies long after the customer wrote. */
export const RECOVERY_WINDOW_MS = 30 * 60_000
export const MAX_RECEIPT_RECOVERIES = 3

const RECOVERY_PATTERN = /^recovery:(\d+):(.+)$/

export type StaleReceiptAction = 'wait' | 'retry' | 'expire'

/** `detail` of a `processing` receipt that is being retried: `recovery:<attempt>:<claimedAt ISO>`. */
export function parseRecoveryDetail(detail: string | null | undefined) {
  const match = detail ? RECOVERY_PATTERN.exec(detail) : null
  if (!match) return { attempt: 0, claimedAt: null }
  return { attempt: Number(match[1]), claimedAt: match[2] }
}

export function recoveryDetail(attempt: number, claimedAt: string) {
  return `recovery:${attempt}:${claimedAt}`
}

export function staleReceiptAction(input: {
  receivedAt: string
  detail: string | null
  now?: number
}): StaleReceiptAction {
  const now = input.now ?? Date.now()
  const { attempt, claimedAt } = parseRecoveryDetail(input.detail)
  const receivedAt = Date.parse(input.receivedAt)
  const attemptStartedAt = claimedAt ? Date.parse(claimedAt) : receivedAt
  if (!Number.isFinite(receivedAt) || !Number.isFinite(attemptStartedAt)) return 'expire'
  if (now - attemptStartedAt < STALE_RECEIPT_MS) return 'wait'
  if (now - receivedAt > RECOVERY_WINDOW_MS || attempt >= MAX_RECEIPT_RECOVERIES) return 'expire'
  return 'retry'
}

export const EXPIRED_RECEIPT_DETAIL =
  'El procesamiento se interrumpió (reinicio o despliegue) y no se reintentó automáticamente. Pide al cliente reenviar el mensaje.'
