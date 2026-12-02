import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/whatsapp/encryption', () => ({ encrypt: (value: string) => `enc:${value}` }))
import { ensureNexodeskEndpoint, nexodeskEventSecret, verifyNexodeskReplySignature } from './events'

const key = Buffer.from('19'.repeat(32), 'hex')
const accountId = '11111111-1111-4111-8111-111111111111'
// Vectors produced by NexoDesk's own implementation (src/server/nexoomni.ts).
const nexodeskSecret = 'whsec_33c893dc49e989e33c6a7d94801e8b8116e7835323a0577b03c7dcb6d0211414'
const nexodeskSignature = 't=1700000000,v1=40f043c16356952acf89f9025a0290392bf80e34050991aca0bbd5569e1dfc08'

describe('NexoDesk channel contract', () => {
  it('derives the same per-account event secret as NexoDesk', () => {
    expect(nexodeskEventSecret(key, accountId)).toBe(nexodeskSecret)
    expect(nexodeskEventSecret(key, accountId.toUpperCase())).toBe(nexodeskSecret)
  })
  it('accepts NexoDesk reply signatures only inside the window and for the exact body', () => {
    const at = 1_700_000_000_000
    expect(verifyNexodeskReplySignature(nexodeskSignature, Buffer.from('{"a":1}'), key, at)).toBe(true)
    expect(verifyNexodeskReplySignature(nexodeskSignature, Buffer.from('{"a":2}'), key, at)).toBe(false)
    expect(verifyNexodeskReplySignature(nexodeskSignature, Buffer.from('{"a":1}'), key, at + 61_000)).toBe(false)
    expect(verifyNexodeskReplySignature(nexodeskSignature, Buffer.from('{"a":1}'), Buffer.from('20'.repeat(32), 'hex'), at)).toBe(false)
    expect(verifyNexodeskReplySignature(null, Buffer.from('{"a":1}'), key, at)).toBe(false)
  })
})

describe('ensureNexodeskEndpoint', () => {
  const calls: { op: string; values?: unknown }[] = []
  let existing: { id: string } | null = null
  const admin = {
    from: () => {
      const query = {
        select: () => query, eq: () => query,
        maybeSingle: async () => ({ data: existing, error: null }),
        update: (values: unknown) => { calls.push({ op: 'update', values }); return { eq: async () => ({ error: null }) } },
        insert: async (values: unknown) => { calls.push({ op: 'insert', values }); return { error: null } },
      }
      return query
    },
  }
  beforeEach(() => {
    calls.length = 0
    existing = null
    vi.stubEnv('NEXODESK_GATEWAY_KEY', '19'.repeat(32))
    vi.stubEnv('NEXODESK_INTERNAL_URL', 'https://desk-private.example.invalid')
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://suite.example.invalid')
  })
  afterEach(() => vi.unstubAllEnvs())

  it('creates one managed endpoint signed with the derived secret', async () => {
    expect(await ensureNexodeskEndpoint(admin as never, accountId, true)).toEqual({ events: 'active' })
    expect(calls).toEqual([{ op: 'insert', values: expect.objectContaining({
      account_id: accountId, integration_type: 'nexodesk', is_active: true, failure_count: 0,
      url: 'https://desk-private.example.invalid/desk/integrations/nexoomni/events',
      events: ['message.received', 'message.sent', 'message.status_updated'], secret: `enc:${nexodeskSecret}`,
    }) }])
  })
  it('re-enables an existing endpoint and clears its failure streak', async () => {
    existing = { id: 'endpoint-1' }
    await ensureNexodeskEndpoint(admin as never, accountId, true)
    expect(calls).toEqual([{ op: 'update', values: expect.objectContaining({ is_active: true, failure_count: 0 }) }])
  })
  it('disables without needing the gateway configuration', async () => {
    vi.stubEnv('NEXODESK_GATEWAY_KEY', '')
    existing = { id: 'endpoint-1' }
    expect(await ensureNexodeskEndpoint(admin as never, accountId, false)).toEqual({ events: 'disabled' })
    expect(calls).toEqual([{ op: 'update', values: { is_active: false } }])
  })
})
