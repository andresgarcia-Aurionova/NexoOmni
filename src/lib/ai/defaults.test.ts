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

  it('limits automatic handoff to a confirmed critical case or explicit human request', () => {
    const prompt = buildSystemPrompt({
      mode: 'auto_reply',
      userPrompt: null,
    })

    expect(prompt).toContain('Emit [[HANDOFF]] only')
    expect(prompt).toContain('DO NOT hand off and DO NOT pause')
    expect(prompt).toContain('[[HANDOFF]]')
  })
})
