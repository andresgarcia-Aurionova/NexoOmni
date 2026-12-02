import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('@/lib/auth/account', () => ({
  ForbiddenError: class ForbiddenError extends Error {},
}))
import { executeDestructiveAction } from './destructive-action'

const args = {
  accountId: 'account-a',
  operatorUserId: 'operator-a',
  operatorEmail: 'operator@example.invalid',
  action: 'wipe_data' as const,
}

describe('platform destructive action boundary', () => {
  it('passes the exact account, actor, action and owner confirmation to the transaction', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { summary: {} }, error: null })
    const db = { rpc } as unknown as SupabaseClient
    const requestId = 'c8195e72-968c-454a-a2c7-b857d5d3b6d2'
    await expect(executeDestructiveAction(db, { ...args, requestId })).resolves.toEqual({ summary: {} })
    expect(rpc).toHaveBeenCalledWith('execute_tenant_destructive_action', {
      p_account_id: args.accountId,
      p_operator_user_id: args.operatorUserId,
      p_operator_email: args.operatorEmail,
      p_action: 'wipe_data',
      p_target_contact_id: null,
      p_request_id: requestId,
      p_reason: null,
    })
  })

  it('rejects invalid confirmation ids before any database call', async () => {
    const rpc = vi.fn()
    const db = { rpc } as unknown as SupabaseClient
    await expect(executeDestructiveAction(db, { ...args, requestId: 'invalid' })).rejects.toThrow('INVALID_OWNER_CONFIRMATION')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('surfaces missing confirmation as forbidden', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '42501' } })
    const db = { rpc } as unknown as SupabaseClient
    await expect(executeDestructiveAction(db, args)).rejects.toThrow('OWNER_CONFIRMATION_REQUIRED')
  })

  it('reports an identity operation that blocks account deletion', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '55000' } })
    const db = { rpc } as unknown as SupabaseClient
    await expect(executeDestructiveAction(db, { ...args, action: 'delete_account' })).rejects.toThrow('IDENTITY_OPERATION_PENDING')
  })

  it('does not treat invalid responses as success', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null })
    const db = { rpc } as unknown as SupabaseClient
    await expect(executeDestructiveAction(db, args)).rejects.toThrow('Invalid destructive action result')
  })
})
