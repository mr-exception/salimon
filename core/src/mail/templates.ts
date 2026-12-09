const templates = {
  verification: ['Verify your Salimon email address', 'Verify your email address'],
  reset: ['Reset your Salimon password', 'Reset your password'],
  'email-change': ['Confirm your Salimon email change', 'Confirm your email change'],
  reactivation: ['Recover your Salimon account', 'Recover your account'],
} as const

export type MailKind = keyof typeof templates

export function renderMail(kind: MailKind, url: string) {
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
