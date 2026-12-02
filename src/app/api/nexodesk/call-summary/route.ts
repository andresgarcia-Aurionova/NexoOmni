import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { ForbiddenError, toErrorResponse } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { requireNexodeskAccess } from '@/lib/account/nexodesk'
import { getAccountEntitlements } from '@/lib/account/entitlements'
import { findCallSummary, SAFE_CALL_ID } from '@/lib/nexodesk/call-summary'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

function admin() {
  return createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } })
}

/** Transcript and AI summary of a PBX call for the NexoDesk ticket that registered it. */
export async function GET(request: Request) {
  try {
    const context = await requireNexodeskAccess()
    if (!hasMinRole(context.role, 'agent')) return NextResponse.json({ error: 'No tienes permiso para ver llamadas.' }, { status: 403, headers })
    const entitlements = await getAccountEntitlements(context.supabase, context.accountId)
    if (!entitlements?.features.yeastar_telephony) throw new ForbiddenError('Esta función no está incluida en el plan activo de la cuenta.')
    const params = new URL(request.url).searchParams
    const callId = params.get('call_id')?.trim() || null
    const phone = params.get('phone')?.trim().slice(0, 40) || null
    const atText = params.get('at')?.trim() || null
    const at = atText ? new Date(atText) : null
    if ((callId && !SAFE_CALL_ID.test(callId)) || (at && Number.isNaN(at.getTime())) || (!callId && !phone)) {
      return NextResponse.json({ error: 'Datos de llamada no válidos.' }, { status: 400, headers })
    }
    const db = admin()
    const config = await db.from('telephony_user_configs').select('extension')
      .eq('account_id', context.accountId).eq('user_id', context.userId).eq('provider', 'yeastar').maybeSingle()
    if (config.error) throw config.error
    const data = await findCallSummary(db, {
      accountId: context.accountId, userId: context.userId, role: context.role, extension: config.data?.extension ?? null,
    }, { callId, phone, at })
    return NextResponse.json({ data }, { headers })
  } catch (error) {
    return toErrorResponse(error)
  }
}
