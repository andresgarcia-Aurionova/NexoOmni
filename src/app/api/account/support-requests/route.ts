import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { getRequestOperators } from '@/lib/platform/request-operators'
import { supportAdminClient } from '@/lib/platform/support-session'

export async function GET() {
  try {
    const ctx = await requireRole('admin')
    const { data, error } = await ctx.supabase
      .from('tenant_support_requests')
      .select('id, operator_user_id, reason, status, created_at, decided_at, expires_at')
      .eq('account_id', ctx.accountId)
      .eq('access_scope', 'summary')
      .order('created_at', { ascending: false })
    if (error) throw error
    const operatorIds = [...new Set((data ?? []).map((row) => row.operator_user_id))]
    if (operatorIds.length === 0) return NextResponse.json({ requests: [] }, { headers: { 'Cache-Control': 'private, no-store' } })
    const operators = await getRequestOperators(supportAdminClient(), ctx.accountId, operatorIds)
    const byId = new Map(operators.map((operator) => [operator.user_id, operator]))
    return NextResponse.json({
      requests: (data ?? []).map((row) => ({
        ...row,
        operator: byId.get(row.operator_user_id) ?? null,
      })),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return toErrorResponse(error)
  }
}
