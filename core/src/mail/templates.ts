const templates = {
  verification: ['Verify your Salimon email address', 'Verify your email address'],
  reset: ['Reset your Salimon password', 'Reset your password'],
  'email-change': ['Confirm your Salimon email change', 'Confirm your email change'],
  reactivation: ['Recover your Salimon account', 'Recover your account'],
} as const

export type ActionMailKind = keyof typeof templates
const accountSecuritySubjects = {
  'suspicious-login': 'A Salimon sign-in required an extra security check',
  'provider-linked': 'A sign-in provider was linked to your Salimon account',
  'provider-unlinked': 'A sign-in provider was removed from your Salimon account',
} as const
export type AccountSecurityMailKind = keyof typeof accountSecuritySubjects
export const isAccountSecurityNotice = (kind: string): kind is AccountSecurityMailKind =>
  Object.hasOwn(accountSecuritySubjects, kind)

export function accountSecurityMail(kind: AccountSecurityMailKind) {
  const subject = accountSecuritySubjects[kind]
  const text = `${subject}. If you did not make this change, contact support.`
  return { subject, text, html: `<p>${text}</p>` }
}

export type NoticeMailKind = AccountSecurityMailKind | 'password-updated' | 'email-changed' | 'account-deleted' | 'account-reactivated'
export type MailKind = ActionMailKind | NoticeMailKind

export function passwordUpdatedMail() {
  const notice = 'Your Salimon password was updated. If you did not make this change, contact support.'
  return { subject: 'Your Salimon password was updated', text: notice, html: `<p>${notice}</p>` }
}

export function emailChangedMail() {
  const notice = 'The email address on your Salimon account was changed. If you did not make this change, contact support.'
  return { subject: 'Your Salimon email address was changed', text: notice, html: `<p>${notice}</p>` }
}

export function accountLifecycleMail(kind: 'account-deleted' | 'account-reactivated') {
  const subject = kind === 'account-deleted' ? 'Your Salimon account was scheduled for deletion'
    : 'Your Salimon account was reactivated'
  const text = `${subject}. If you did not request this, contact support.`
  return { subject, text, html: `<p>${text}</p>` }
}

export function renderMail(kind: ActionMailKind, url: string) {
  const parsed = new URL(url)
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Invalid mail action URL')
  }
  if (!Object.hasOwn(templates, kind)) throw new Error('Invalid mail kind')
  const [subject, action] = templates[kind]
  const href = parsed.href.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return {
    subject,
    text: `${action}: ${parsed.href}\n\nIf you did not request this, you can ignore this message.`,
    html: `<p><a href="${href}">${action}</a></p><p>If you did not request this, you can ignore this message.</p>`,
  }
}
