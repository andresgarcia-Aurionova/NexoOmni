import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { withIdentityOperation } from './identity-operation'

function database(beginError: { code: string } | null = null, finishError: { code: string } | null = null) {
  const rpc = vi.fn().mockImplementation((name: string) => Promise.resolve(name === 'begin_platform_identity_operation'
    ? { data: beginError ? null : 'operation-id', error: beginError }
    : { data: null, error: finishError }))
  return { db: { rpc } as unknown as SupabaseClient, rpc }
}

describe('platform identity operation guard', () => {
  it('refuses to execute work outside setup', async () => {
    const { db, rpc } = database({ code: '42501' })
    const run = vi.fn()
    const response = await withIdentityOperation(db, 'account', 'actor', 'member_create', run)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ code: 'IDENTITY_SETUP_REQUIRED' })
    expect(run).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('refuses another operation while an earlier operation is open', async () => {
    const { db, rpc } = database({ code: '55000' })
    const run = vi.fn()
    const response = await withIdentityOperation(db, 'account', 'actor', 'member_invite', run)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 'IDENTITY_OPERATION_PENDING' })
    expect(run).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('finishes after success and passes the verified identity', async () => {
    const { db, rpc } = database()
    const response = await withIdentityOperation(db, 'account', 'actor', 'owner_update', async (mark) => {
      mark()
      return NextResponse.json({ updated: true })
    })
    expect(response.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('finish_platform_identity_operation', { p_operation_id: 'operation-id', p_actor_user_id: 'actor' })
  })

  it('finishes a rejected validation before a mutation starts', async () => {
    const { db, rpc } = database()
    const response = await withIdentityOperation(db, 'account', 'actor', 'member_create',
      async () => NextResponse.json({ code: 'FULL' }, { status: 409 }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 'FULL' })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('finishes after a confirmed mutation rejection with no effect', async () => {
    const { db, rpc } = database()
    const response = await withIdentityOperation(db, 'account', 'actor', 'member_create', async (mark, reject) => {
      mark()
      reject()
      return NextResponse.json({ code: 'DUPLICATE' }, { status: 409 })
    })
    expect(await response.json()).toEqual({ code: 'DUPLICATE' })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('finishes before propagating a failed read that preceded any mutation', async () => {
    const { db, rpc } = database()
    const error = new Error('read failed')
    await expect(withIdentityOperation(db, 'account', 'actor', 'member_create', async () => {
      throw error
    })).rejects.toBe(error)
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('reports uncertainty if beginning the guard fails unexpectedly', async () => {
    const { db } = database({ code: 'network' })
    const run = vi.fn()
    const response = await withIdentityOperation(db, 'account', 'actor', 'member_create', run)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
    expect(run).not.toHaveBeenCalled()
  })

  it('reports uncertainty if beginning the guard throws or returns no id', async () => {
    const thrown = database()
    thrown.rpc.mockRejectedValueOnce(new Error('connection lost'))
    const run = vi.fn()
    const response = await withIdentityOperation(thrown.db, 'account', 'actor', 'member_create', run)
    expect(await response.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
    expect(run).not.toHaveBeenCalled()

    const missing = database()
    missing.rpc.mockResolvedValueOnce({ data: null, error: null })
    const missingResponse = await withIdentityOperation(missing.db, 'account', 'actor', 'member_create', run)
    expect(await missingResponse.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
    expect(run).not.toHaveBeenCalled()
  })

  it('keeps the operation open if a mutation failed or its outcome is uncertain', async () => {
    const { db, rpc } = database()
    const response = await withIdentityOperation(db, 'account', 'actor', 'member_create', async (mark) => {
      mark()
      throw new Error('network failure')
    })
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('never reports success when closing the guard fails', async () => {
    const { db } = database(null, { code: 'network' })
    const response = await withIdentityOperation(db, 'account', 'actor', 'member_update',
      async () => NextResponse.json({ updated: true }))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ code: 'IDENTITY_REVIEW_REQUIRED' })
  })
})
