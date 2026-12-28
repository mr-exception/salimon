/** The two screens that a Google sign-in can start from. Core knows both by name and has the same return addresses. */
export type GoogleEntry = 'game' | 'account-preview'
const addresses: Readonly<Record<GoogleEntry, { home: string; back: string }>> = {
  game: { home: '/', back: '/auth/google/return' },
  'account-preview': { home: '/account-preview', back: '/account-preview/google/return' },
}

/** What Core's hint says. It only chooses words. Whether someone is signed in or can register is a question for Core. */
export type GoogleHint = 'signed-in' | 'registration' | 'canceled' | 'failed'
const hints: readonly string[] = ['signed-in', 'registration', 'canceled', 'failed'] satisfies GoogleHint[]

export const previewPaths: readonly string[] = Object.values(addresses['account-preview'])

/** Undefined anywhere but on the return address. A reload of that address has no hint any more. */
export function googleReturn(entry: GoogleEntry, { pathname, search }: Pick<Location, 'pathname' | 'search'>) {
  if (pathname !== addresses[entry].back) return
  const hint = new URLSearchParams(search).get('google')
  return { hint: hint !== null && hints.includes(hint) ? hint as GoogleHint : undefined }
}

/** Drop the hint and keep the address, so that a reload can still find an unfinished registration. */
export function clearHint(entry: GoogleEntry) {
  if (location.pathname === addresses[entry].back && (location.search || location.hash)) {
    history.replaceState(null, '', addresses[entry].back)
  }
}

export function leaveReturn(entry: GoogleEntry) {
  if (location.pathname === addresses[entry].back) history.replaceState(null, '', addresses[entry].home)
}
