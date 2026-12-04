import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { replyToZernioEmailThread, ZernioApiError } from './server'

describe('replyToZernioEmailThread', () => {
  beforeEach(() => {
    process.env.ZERNIO_API_KEY = 'test-key'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.ZERNIO_API_KEY
  })

  it('replies to the latest Gmail message instead of the thread as an inbox conversation', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: {
          id: 'thread-1',
          messages: [
            { id: 'message-1', from: { email: 'client@example.com' } },
            { id: 'message-2', from: { email: 'mailbox@example.com' }, direction: 'outbound' },
          ],
        },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { id: 'sent-message-1' },
      }), { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      replyToZernioEmailThread('thread-1', 'account-1', 'Gracias, te confirmo.'),
    ).resolves.toBe('sent-message-1')

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://zernio.com/api/v1/email/threads/thread-1?accountId=account-1',
      expect.objectContaining({ cache: 'no-store' }),
    )
    const secondUrl = String(fetchMock.mock.calls[1][0])
    const secondInit = fetchMock.mock.calls[1][1] as RequestInit
    expect(secondUrl).toBe(
      'https://zernio.com/api/v1/email/messages/message-1/reply',
    )
    expect(JSON.parse(String(secondInit.body))).toEqual({
      accountId: 'account-1',
      text: 'Gracias, te confirmo.',
    })
  })

  it('fails clearly when the thread has no replyable message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(
      JSON.stringify({ data: { id: 'thread-1', messages: [] } }),
      { status: 200 },
    )))

    await expect(
      replyToZernioEmailThread('thread-1', 'account-1', 'Hola'),
    ).rejects.toThrow('no contiene un mensaje al que responder')
  })

  it('preserves provider failures from the email reply endpoint', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { messages: [{ id: 'message-1' }] },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: { code: 'payment_required', message: 'Payment method required' },
      }), { status: 402 })))

    await expect(
      replyToZernioEmailThread('thread-1', 'account-1', 'Hola'),
    ).rejects.toBeInstanceOf(ZernioApiError)
  })
})
