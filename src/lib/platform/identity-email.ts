export function identityEmailsMatch(profileEmail: string | null | undefined, authEmail: string | null | undefined): boolean {
  const profile = profileEmail?.trim().toLowerCase()
  const auth = authEmail?.trim().toLowerCase()
  return Boolean(profile && auth && profile === auth)
}
