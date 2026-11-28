import { beforeEach, describe, expect, it, vi } from 'vitest'

const from = vi.fn()

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({ from }),
}))

const { findActiveKeyByHash } = await import('./store')

function keyLookup(row: Record<string, unknown> | null, subscription: Record<string, unknown> | null) {
  from.mockImplementation((table: string) => ({
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(
      table === 'api_keys'
        ? { data: row, error: null }
        : { data: subscription, error: null },
    ),
  }))
}

beforeEach(() => {
  from.mockReset()
})

describe('findActiveKeyByHash', () => {
  const key = {
    id: 'key-1',
    account_id: 'account-1',
    created_by: 'user-1',
    name: 'Integration key',
    scopes: ['contacts:read'],
    expires_at: null,
    revoked_at: null,
  }

  it('returns a key whose account is active', async () => {
    keyLookup(key, { status: 'active', ends_at: null, grace_days: 0 })

    await expect(findActiveKeyByHash('hash')).resolves.toEqual(key)
  })

  it.each(['suspended', 'cancelled'])('rejects a key whose account is %s', async (status) => {
    keyLookup(key, { status, ends_at: null, grace_days: 30 })

    await expect(findActiveKeyByHash('hash')).resolves.toBeNull()
  })

  it('rejects a key after the subscription and grace period expire', async () => {
    keyLookup(key, {
      status: 'active',
      ends_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      grace_days: 1,
    })

    await expect(findActiveKeyByHash('hash')).resolves.toBeNull()
  })
})
