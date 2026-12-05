type SmtpRecipientResult = {
  accepted?: unknown
  rejected?: unknown
}

export function assertSmtpRecipientAccepted(result: SmtpRecipientResult): void {
  const rejected = Array.isArray(result.rejected) ? result.rejected : []
  const accepted = Array.isArray(result.accepted) ? result.accepted : []
  if (rejected.length > 0) {
    throw new Error('El servidor SMTP rechazó al menos un destinatario.')
  }
  if (accepted.length === 0) {
    throw new Error('El servidor SMTP no confirmó la recepción del correo.')
  }
}
