import { describe, expect, it } from 'vitest'

import { analyzedMediaMessageText } from './inbound-media'

describe('analyzedMediaMessageText', () => {
  it('uses the voice transcript as the actionable inbound text', () => {
    expect(
      analyzedMediaMessageText({
        content_text: '[Mensaje sin texto]',
        media_transcript: 'Necesito hablar de facturación',
        media_description: null,
      }),
    ).toBe('Necesito hablar de facturación')
  })

  it('preserves an image caption and appends its visual context', () => {
    expect(
      analyzedMediaMessageText({
        content_text: 'Esta es mi reservación',
        media_transcript: null,
        media_description: 'Captura de una reservación para el sábado a las 20:00',
      }),
    ).toBe(
      'Esta es mi reservación\n[Imagen recibida: Captura de una reservación para el sábado a las 20:00]',
    )
  })

  it('does not turn a platform placeholder into a flow reply', () => {
    expect(
      analyzedMediaMessageText({
        content_text: '[Mensaje sin texto]',
        media_transcript: null,
        media_description: null,
      }),
    ).toBeNull()
  })
})
