import { describe, expect, it } from 'vitest'

import { buildSystemPrompt } from './defaults'

describe('buildSystemPrompt', () => {
  it('adds short, empathetic hospitality rules and safe continuity', () => {
    const prompt = buildSystemPrompt({
      mode: 'auto_reply',
      userPrompt: null,
      conversationContext: {
        summary: 'Ayer pidió opciones para una reserva',
        sentiment: 'positive',
        nextBestAction: 'Confirmar fecha',
        channelType: 'zernio_whatsapp',
        sourceLabel: 'Metz',
      },
    })

    expect(prompt).toContain('ask only one missing question at a time')
    expect(prompt).toContain('Recognize emotionally meaningful events')
    expect(prompt).toContain('Ayer pidió opciones para una reserva')
    expect(prompt).toContain('Do not use it to cross into another line')
  })

  it('requires an empathetic acknowledgement when handing off', () => {
    const prompt = buildSystemPrompt({
      mode: 'auto_reply',
      userPrompt: null,
    })

    expect(prompt).toContain('one brief empathetic acknowledgment')
    expect(prompt).toContain('[[HANDOFF]]')
  })
})
