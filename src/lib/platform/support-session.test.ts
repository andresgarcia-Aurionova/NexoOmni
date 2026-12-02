import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('@/lib/auth/account', () => ({
  ForbiddenError: class ForbiddenError extends Error {},
}))

import { getActiveSupportSession, startSupportSession } from './support-session'

describe('support session authorization boundary', () => {
  it('passes the account and verified operator to the database check', async () => {
    const session = { id: 'session', account_id: 'account-a', support_request_id: 'request' }
    const rpc = vi.fn().mockReturnValue({ maybeSingle: async () => ({ data: session, error: null }) })
    const db = { rpc } as unknown as SupabaseClient
    expect(await getActiveSupportSession(db, 'account-a', 'operator-a')).toEqual(session)
    expect(rpc).toHaveBeenCalledWith('get_authorized_platform_support_session', {
      p_account_id: 'account-a', p_operator_user_id: 'operator-a',
    })
  })

  it('returns no session when the database denies authorization', async () => {
    const rpc = vi.fn().mockReturnValue({ maybeSingle: async () => ({ data: null, error: null }) })
    const db = { rpc } as unknown as SupabaseClient
    expect(await getActiveSupportSession(db, 'account-a', 'operator-a')).toBeNull()
  })

  it('does not silently ignore database failures', async () => {
    const error = new Error('database unavailable')
    const rpc = vi.fn().mockReturnValue({ maybeSingle: async () => ({ data: null, error }) })
    const db = { rpc } as unknown as SupabaseClient
    await expect(getActiveSupportSession(db, 'account-a', 'operator-a')).rejects.toBe(error)
  })

  it('maps database authorization denials without creating a session itself', async () => {
    const args = { accountId: 'account-a', operatorUserId: 'operator-a', operatorEmail: 'operator@example.invalid', reason: 'Support', minutes: 60 }
    const rpc = vi.fn().mockReturnValue({ single: async () => ({ data: null, error: { code: '42501' } }) })
    const db = { rpc } as unknown as SupabaseClient
    await expect(startSupportSession(db, args)).rejects.toThrow('SUPPORT_AUTHORIZATION_REQUIRED')
    expect(rpc).toHaveBeenCalledWith('create_authorized_support_session', {
      p_account_id: args.accountId, p_operator_user_id: args.operatorUserId, p_operator_email: args.operatorEmail,
      p_reason: args.reason, p_minutes: 60,
    })
  })
})
