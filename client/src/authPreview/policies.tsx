function publicLink(value: unknown) {
  if (typeof value !== 'string') return
  try { const url = new URL(value); if (url.protocol === 'https:' && !url.username && !url.password) return url.href } catch { return }
}

const termsVersion = import.meta.env.VITE_B1_TERMS_VERSION as string | undefined
const privacyVersion = import.meta.env.VITE_B1_PRIVACY_VERSION as string | undefined
const terms = publicLink(import.meta.env.VITE_B1_TERMS_URL)
const privacy = publicLink(import.meta.env.VITE_B1_PRIVACY_URL)

/** The policies that a new player accepts. Without them this build offers no registration. */
export const policies = terms && privacy && termsVersion && privacyVersion ? { termsVersion, privacyVersion, terms, privacy } : undefined

export function UsernameField() {
  return <div className="account-field">
    <label htmlFor="new-username">Username</label>
    <input id="new-username" name="username" autoComplete="username" required minLength={3} maxLength={24} pattern="[A-Za-z0-9_]+"
      title="Letters, digits and underscores" aria-describedby="username-rule" />
    <small id="username-rule">3 to 24 letters, digits or underscores. You cannot change it later.</small>
  </div>
}

export function Consent({ to }: { to: NonNullable<typeof policies> }) {
  return <label className="account-consent"><input name="consent" type="checkbox" required />
    <span>I accept the <a href={to.terms} target="_blank" rel="noreferrer">terms</a> and <a href={to.privacy} target="_blank" rel="noreferrer">privacy policy</a>.</span></label>
}
