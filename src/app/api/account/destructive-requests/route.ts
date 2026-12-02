import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { getRequestOperators } from '@/lib/platform/request-operators'
import { supportAdminClient } from '@/lib/platform/support-session'

export async function GET() {
  try {
    const ctx = await requireRole('owner')
    const { data, error } = await ctx.supabase.from('tenant_destructive_requests')
      .select('id, operator_user_id, action, target_contact_id, target_contact_snapshot, reason, status, expires_at, created_at')
      .eq('account_id', ctx.accountId).order('created_at', { ascending: false })
    if (error) throw error
    if (!data?.length) return NextResponse.json({ requests: [] }, { headers: { 'Cache-Control': 'private, no-store' } })
    const operatorIds = [...new Set(data.map((row) => row.operator_user_id))]
    const contactIds = [...new Set(data.flatMap((row) => row.target_contact_id ? [row.target_contact_id] : []))]
    const db = supportAdminClient()
    const operators = await getRequestOperators(db, ctx.accountId, operatorIds)
    const contacts = contactIds.length
      ? await db.from('contacts').select('id, name, phone, deleted_at').eq('account_id', ctx.accountId).in('id', contactIds)
      : { data: [], error: null }
    if (contacts.error) throw contacts.error
    const operatorById = new Map(operators.map((row) => [row.user_id, row]))
    const contactById = new Map((contacts.data ?? []).map((row) => [row.id, row]))
    return NextResponse.json({
      requests: data.map((row) => ({
        ...row,
        operator: operatorById.get(row.operator_user_id) ?? null,
        contact: row.target_contact_id ? contactById.get(row.target_contact_id) ?? null : null,
      })),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return toErrorResponse(error)
  }
}
