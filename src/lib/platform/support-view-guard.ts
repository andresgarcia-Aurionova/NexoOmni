export function createSupportViewGuard() {
  let generation = 0
  return {
    begin: () => ++generation,
    invalidate: () => { generation++ },
    isCurrent: (token: number, expiresAt?: string) => {
      if (token !== generation) return false
      if (!expiresAt) return true
      const expiry = Date.parse(expiresAt)
      return Number.isFinite(expiry) && expiry > Date.now()
    },
  }
}
