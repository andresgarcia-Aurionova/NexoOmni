import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { requireNexodeskAccess } from '@/lib/account/nexodesk'
import { nexodeskTemplateOptions } from '@/lib/nexodesk/templates'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const headers = { 'Cache-Control': 'no-store' }

export async function GET(request: Request) {
  try {
    const context = await requireNexodeskAccess()
    if (!hasMinRole(context.role, 'agent')) return NextResponse.json({ error: 'No tienes permiso para enviar plantillas.' }, { status: 403, headers })
    const conversationId = new URL(request.url).searchParams.get('conversation_id')?.trim() ?? ''
    if (!UUID.test(conversationId)) return NextResponse.json({ error: 'Conversación no válida.' }, { status: 400, headers })
    const data = await nexodeskTemplateOptions(context.supabase, context.accountId, conversationId)
    if (!data) return NextResponse.json({ error: 'No encontramos la conversación.' }, { status: 404, headers })
    return NextResponse.json({ data }, { headers })
  } catch (error) {
    return toErrorResponse(error)
  }
}
