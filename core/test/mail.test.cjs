const { generateKeyPairSync, sign } = require('node:crypto')
const assert = require('node:assert/strict')
const test = require('node:test')
const { accountLifecycleMail, accountSecurityMail, emailChangedMail, passwordUpdatedMail, renderMail } = require('../dist/mail/templates')
const { createMailNotificationHandler } = require('../dist/mail/sns')

const topic = 'arn:aws:sns:eu-central-1:123456789012:fixture'

function notification(event, privateKey) {
  const envelope = {
    Type: 'Notification', TopicArn: topic, MessageId: 'fixture', Timestamp: '2026-12-09T00:00:00Z',
    Message: JSON.stringify(event), SignatureVersion: '2',
    SigningCertURL: 'https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-abc123.pem',
  }
  const canonical = ['Message', 'MessageId', 'Timestamp', 'TopicArn', 'Type'].map(key => `${key}\n${envelope[key]}\n`).join('')
  envelope.Signature = sign('RSA-SHA256', Buffer.from(canonical), privateKey).toString('base64')
  return envelope
}

test('templates produce plain and escaped HTML action links', () => {
  const mail = renderMail('verification', 'https://example.test/action?a=1&b=2')
  assert.match(mail.text, /a=1&b=2/)
  assert.match(mail.html, /a=1&amp;b=2/)
  assert.throws(() => renderMail('reset', 'javascript:alert(1)'))
})

test('SNS authenticates exact topic and signature before suppressing permanent bounces and complaints', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const suppressed = []
  let keyLoads = 0
  const handle = createMailNotificationHandler(topic, async (...args) => suppressed.push(args), async () => {
    keyLoads++
    return publicKey
  })
  const targets = [{ emailAddress: 'user@example.test' }]
  const bounce = bounceType => notification({ eventType: 'Bounce', bounce: { bounceType, bouncedRecipients: targets } }, privateKey)
  await assert.rejects(handle(JSON.stringify({ ...bounce('Permanent'), TopicArn: topic + '-other' })))
  await assert.rejects(handle(JSON.stringify({ ...bounce('Permanent'), SigningCertURL: 'https://example.test/cert.pem' })))
  assert.equal(keyLoads, 0)
  await assert.rejects(handle(JSON.stringify({ ...bounce('Transient'), Message: bounce('Permanent').Message })))
  await handle(JSON.stringify(bounce('Transient')))
  assert.equal(suppressed.length, 0)
  await handle(JSON.stringify(bounce('Permanent')))
  await handle(JSON.stringify(notification({ notificationType: 'Complaint', complaint: { complainedRecipients: targets } }, privateKey)))
  assert.deepEqual(suppressed, [['user@example.test', 'bounce'], ['user@example.test', 'complaint']])
})

test('password update notification has no action link or credential data', () => {
  const mail = passwordUpdatedMail()
  assert.equal(mail.subject, 'Your Salimon password was updated')
  assert.match(mail.text, /contact support/)
  assert.match(mail.html, /contact support/)
  assert.doesNotMatch(mail.text + mail.html, /https?:|href=|token/i)
})

test('old-address security notice is distinct and contains no action or new address', () => {
  const mail = emailChangedMail()
  assert.notEqual(mail.subject, renderMail('email-change', 'https://fixture.example.test/confirm').subject)
  assert.match(mail.text, /contact support/)
  assert.match(mail.html, /contact support/)
  assert.doesNotMatch(mail.text + mail.html, /https?:|href=|token/i)
})

test('account lifecycle notices contain no recovery proof or link', () => {
  const deletion = accountLifecycleMail('account-deleted')
  const reactivated = accountLifecycleMail('account-reactivated')
  assert.notEqual(deletion.subject, reactivated.subject)
  for (const mail of [deletion, reactivated]) {
    assert.match(mail.text, /contact support/)
    assert.doesNotMatch(mail.text + mail.html, /https?:|href=|token|proof/i)
  }
})

test('security notices distinguish committed actions without exposing details', () => {
  const notices = ['provider-linked', 'provider-unlinked', 'suspicious-login'].map(accountSecurityMail)
  assert.equal(new Set(notices.map(notice => notice.subject)).size, 3)
  for (const notice of notices) {
    assert.match(notice.text, /contact support/)
    assert.doesNotMatch(notice.text + notice.html, /https?:|href=|token|password|@/i)
  }
})
