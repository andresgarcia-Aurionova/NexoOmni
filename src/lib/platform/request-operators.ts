import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'

const operatorsSchema = z.array(z.object({
  user_id: z.string().uuid(),
  full_name: z.string().nullable(),
  email: z.string().nullable(),
}))

export async function getRequestOperators(db: SupabaseClient, accountId: string, operatorIds: string[]) {
  const { data, error } = await db.rpc('get_support_request_operators', {
    p_account_id: accountId,
    p_operator_ids: operatorIds,
  })
  if (error) throw error
  return operatorsSchema.parse(data)
}
