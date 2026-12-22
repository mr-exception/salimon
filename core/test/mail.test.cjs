const { generateKeyPairSync, sign } = require('node:crypto')
const assert = require('node:assert/strict')
const test = require('node:test')
const { accountLifecycleMail, accountSecurityMail, emailChangedMail, passwordUpdatedMail, renderMail } = require('../dist/mail/templates')
const { createMailNotificationHandler, isMailTopic } = require('../dist/mail/sns')
const { resolveMailRegion } = require('../dist/mail/region')
const { sesProvider } = require('../dist/mail/provider')
const { SESv2Client } = require('@aws-sdk/client-sesv2')

const topic = 'arn:aws:sns:eu-central-1:123456789012:fixture'

function notification(event, privateKey, region = 'eu-central-1') {
  const envelope = {
    Type: 'Notification', TopicArn: topic.replace('eu-central-1', region), MessageId: 'fixture', Timestamp: '2026-12-09T00:00:00Z',
    Message: JSON.stringify(event), SignatureVersion: '2',
    SigningCertURL: `https://sns.${region}.amazonaws.com/SimpleNotificationService-abc123.pem`,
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

test('mail region defaults to Frankfurt and only accepts approved exact regions', () => {
  assert.equal(resolveMailRegion(), 'eu-central-1')
  assert.equal(resolveMailRegion('us-east-1'), 'us-east-1')
  for (const invalid of ['', 'us-east-1 ', 'https://sns.us-east-1.amazonaws.com', 'cn-north-1']) {
    assert.throws(() => resolveMailRegion(invalid), /Invalid AWS mail region/)
  }
  const virginia = topic.replace('eu-central-1', 'us-east-1')
  assert.equal(isMailTopic(topic), true)
  assert.equal(isMailTopic(virginia), false)
  assert.equal(isMailTopic(virginia, 'us-east-1'), true)
  assert.equal(isMailTopic(topic, 'us-east-1'), false)
  assert.equal(isMailTopic(virginia + '\n', 'us-east-1'), false)
  assert.equal(isMailTopic(virginia.replace('123456789012', '123'), 'us-east-1'), false)
  assert.throws(() => createMailNotificationHandler(topic, async () => {}, undefined, 'us-east-1'), /Invalid SNS topic/)
})

test('SES client uses the selected region and retains one SDK attempt', async t => {
  const observed = []
  t.mock.method(SESv2Client.prototype, 'send', async function (command, options) {
    observed.push({ region: await this.config.region(), maxAttempts: await this.config.maxAttempts(), input: command.input, signal: options.abortSignal })
    return { MessageId: 'fixture' }
  })
  const signal = new AbortController().signal
  const message = { id: 'outbox', to: 'user@example.test', subject: 'test', text: 'test', html: '<p>test</p>' }
  assert.equal(await sesProvider('fixture').send(message, signal), 'fixture')
  assert.equal(await sesProvider('fixture', undefined, 'us-east-1').send(message, signal), 'fixture')
  assert.deepEqual(observed.map(x => x.region), ['eu-central-1', 'us-east-1'])
  for (const x of observed) {
    assert.equal(x.maxAttempts, 1)
    assert.equal(x.input.ConfigurationSetName, 'fixture')
    assert.equal(x.input.FromEmailAddress, 'Salimon <noreply@salimon.net>')
    assert.equal(x.signal, signal)
  }
})

test('Virginia SNS requires a matching configured topic, region, cert host and signature v2', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const virginia = topic.replace('eu-central-1', 'us-east-1')
  const event = { eventType: 'Complaint', complaint: { complainedRecipients: [{ emailAddress: 'user@example.test' }] } }
  const envelope = notification(event, privateKey, 'us-east-1')
  const suppressed = []
  let keyLoads = 0
  const handle = createMailNotificationHandler(virginia, async (...args) => suppressed.push(args), async url => {
    keyLoads++
    assert.equal(url.origin, 'https://sns.us-east-1.amazonaws.com')
    return publicKey
  }, 'us-east-1')
  for (const invalid of [
    { ...envelope, TopicArn: topic },
    { ...envelope, SigningCertURL: envelope.SigningCertURL.replace('us-east-1', 'eu-central-1') },
    { ...envelope, SigningCertURL: envelope.SigningCertURL.replace('amazonaws.com', 'amazonaws.com.example.test') },
    { ...envelope, SignatureVersion: '1' },
  ]) await assert.rejects(handle(JSON.stringify(invalid)))
  assert.equal(keyLoads, 0)
  assert.deepEqual(suppressed, [])
  await handle(JSON.stringify(envelope))
  assert.equal(keyLoads, 1)
  assert.deepEqual(suppressed, [['user@example.test', 'complaint']])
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
