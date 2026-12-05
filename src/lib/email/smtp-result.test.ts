import { describe, expect, it } from 'vitest'
import { assertSmtpRecipientAccepted } from './smtp-result'

describe('assertSmtpRecipientAccepted', () => {
  it('accepts a response only when SMTP confirms a recipient', () => {
    expect(() => assertSmtpRecipientAccepted({
      accepted: ['recipient@example.com'],
      rejected: [],
    })).not.toThrow()
  })

  it('rejects explicit SMTP rejection and unconfirmed acceptance', () => {
    expect(() => assertSmtpRecipientAccepted({
      accepted: [],
      rejected: ['recipient@example.com'],
    })).toThrow('rechazó')
    expect(() => assertSmtpRecipientAccepted({
      accepted: [],
      rejected: [],
    })).toThrow('no confirmó')
  })
})
