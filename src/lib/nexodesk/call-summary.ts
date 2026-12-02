import type { SupabaseClient } from '@supabase/supabase-js'
import { hasMinRole, type AccountRole } from '@/lib/auth/roles'
import { normalizeCallSummary } from '@/lib/telephony/call-summary'

export type CallLookup = { callId: string | null; phone: string | null; at: Date | null }
export type CallSummaryRow = {
  call_id: string | null; session_call_id: string | null; customer_phone: string | null; started_at: string | null
  agent_user_id: string | null; agent_extension: string | null; transcript: string | null; summary: string | null
  key_points: unknown; action_items: unknown; sentiment: string | null; duration_seconds: number | null
  transcription_status: string | null
}

const COLUMNS = 'call_id, session_call_id, customer_phone, started_at, agent_user_id, agent_extension, transcript, summary, key_points, action_items, sentiment, duration_seconds, transcription_status'
const WINDOW_MS = 10 * 60_000
/** Values interpolated into PostgREST `or()` filters must never carry separators. */
export const SAFE_CALL_ID = /^[A-Za-z0-9._:-]{1,120}$/

export const phoneTail = (value: string | null | undefined) => (value ?? '').replace(/\D/g, '').slice(-10)

/** Exact PBX call id wins; otherwise the closest call with the same number within ±10 minutes. */
export function pickCallTranscription(rows: CallSummaryRow[], lookup: CallLookup) {
  if (lookup.callId) {
    const exact = rows.find((row) => row.call_id === lookup.callId || row.session_call_id === lookup.callId)
    if (exact) return exact
  }
  const tail = phoneTail(lookup.phone)
  if (tail.length < 7 || !lookup.at) return null
  const at = lookup.at.getTime()
  return rows
    .filter((row) => phoneTail(row.customer_phone) === tail && row.started_at)
    .map((row) => ({ row, distance: Math.abs(new Date(row.started_at as string).getTime() - at) }))
    .filter((item) => item.distance <= WINDOW_MS)
    .sort((a, b) => a.distance - b.distance)[0]?.row ?? null
}

function items(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.map((item) => typeof item === 'string' ? item : typeof (item as { description?: unknown })?.description === 'string' ? (item as { description: string }).description : null)
    .filter((item): item is string => Boolean(item)).slice(0, 10)
}

export function presentCallSummary(row: CallSummaryRow | null) {
  if (!row) return null
  const ready = row.transcription_status === 'completed' && Boolean(row.transcript)
  return {
    status: ready ? 'ready' as const : row.transcription_status === 'failed' ? 'unavailable' as const : 'pending' as const,
    summary: normalizeCallSummary(row.summary),
    transcript: ready ? row.transcript : null,
    keyPoints: items(row.key_points),
    actionItems: items(row.action_items),
    sentiment: row.sentiment,
    durationSeconds: row.duration_seconds,
    startedAt: row.started_at,
  }
}

/** Agents only see their own calls; supervisors and above see the whole account. */
export async function findCallSummary(
  db: SupabaseClient,
  scope: { accountId: string; userId: string; role: AccountRole; extension: string | null },
  lookup: CallLookup,
) {
  const base = () => {
    let query = db.from('yeastar_call_transcriptions').select(COLUMNS).eq('account_id', scope.accountId)
    if (!hasMinRole(scope.role, 'supervisor')) {
      query = scope.extension && /^\d{1,12}$/.test(scope.extension)
        ? query.or(`agent_user_id.eq.${scope.userId},agent_extension.eq.${scope.extension}`)
        : query.eq('agent_user_id', scope.userId)
    }
    return query
  }
  if (lookup.callId && SAFE_CALL_ID.test(lookup.callId)) {
    const exact = await base().or(`call_id.eq.${lookup.callId},session_call_id.eq.${lookup.callId}`).limit(5)
    if (exact.error) throw exact.error
    const found = pickCallTranscription((exact.data ?? []) as CallSummaryRow[], lookup)
    if (found) return presentCallSummary(found)
  }
  const tail = phoneTail(lookup.phone)
  if (tail.length < 7 || !lookup.at) return null
  const nearby = await base().ilike('customer_phone', `%${tail}%`)
    .gte('started_at', new Date(lookup.at.getTime() - WINDOW_MS).toISOString())
    .lte('started_at', new Date(lookup.at.getTime() + WINDOW_MS).toISOString())
    .limit(10)
  if (nearby.error) throw nearby.error
  return presentCallSummary(pickCallTranscription((nearby.data ?? []) as CallSummaryRow[], lookup))
}
