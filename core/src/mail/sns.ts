import { verify, X509Certificate, type KeyObject } from 'node:crypto'
import { defaultMailRegion, resolveMailRegion, type MailRegion } from './region'

const limit = 256 * 1024

/** A dependency failed before the notification could be verified or applied, so a retry may succeed. */
export class MailNotificationUnavailable extends Error {}

async function dependency<T>(work: Promise<T>) {
  try {
    return await work
  } catch (cause) {
    throw new MailNotificationUnavailable('Mail notification dependency unavailable', { cause })
  }
}

export function isMailTopic(value: string, region: MailRegion = defaultMailRegion) {
  const match = /^arn:aws:sns:(eu-central-1|us-east-1):\d{12}:[A-Za-z0-9_-]{1,256}$/.exec(value)
  return match?.[0] === value && match[1] === region
}

async function certificateKey(url: URL) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!response.ok || !response.body) throw new Error('SNS certificate unavailable')
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 16_384) throw new Error('Invalid SNS certificate size')
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel()
  }
  const certificate = new X509Certificate(Buffer.concat(chunks))
  if (!(new Date(certificate.validFrom) <= new Date() && new Date() <= new Date(certificate.validTo))) {
    throw new Error('Invalid SNS certificate validity')
  }
  return certificate.publicKey
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid SNS payload')
  return value as Record<string, unknown>
}

export function createMailNotificationHandler(
  topic: string,
  suppress: (email: string, reason: 'bounce' | 'complaint') => Promise<void>,
  loadKey: (url: URL) => Promise<KeyObject> = certificateKey,
  region: MailRegion = defaultMailRegion,
) {
  const validatedRegion = resolveMailRegion(region)
  if (!isMailTopic(topic, validatedRegion)) throw new Error('Invalid SNS topic')
  return async (body: string) => {
    if (Buffer.byteLength(body) > limit) throw new Error('Invalid SNS notification size')
    const envelope = object(JSON.parse(body))
    if (envelope.Type !== 'Notification' || envelope.TopicArn !== topic || envelope.SignatureVersion !== '2') {
      throw new Error('Unexpected SNS notification')
    }
    const fields = ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
    const data = fields.filter(field => field !== 'Subject' || envelope.Subject !== undefined).map(field => {
      const value = envelope[field]
      if (typeof value !== 'string') throw new Error('Invalid SNS field')
      return `${field}\n${value}\n`
    }).join('')
    if (typeof envelope.SigningCertURL !== 'string' || typeof envelope.Signature !== 'string') throw new Error('Invalid SNS signature')
    const url = new URL(envelope.SigningCertURL)
    const host = `sns.${validatedRegion}.amazonaws.com`
    if (url.origin !== `https://${host}` || url.href !== `https://${host}${url.pathname}` ||
        !/^\/SimpleNotificationService-[a-fA-F0-9]+\.pem$/.test(url.pathname)) throw new Error('Invalid SNS certificate URL')
    if (!verify('RSA-SHA256', Buffer.from(data), await dependency(loadKey(url)), Buffer.from(envelope.Signature, 'base64'))) {
      throw new Error('Invalid SNS signature')
    }

    const event = object(JSON.parse(envelope.Message as string))
    const type = event.eventType ?? event.notificationType
    if (type !== 'Bounce' && type !== 'Complaint') return
    const feedback = object(type === 'Bounce' ? event.bounce : event.complaint)
    if (type === 'Bounce' && feedback.bounceType !== 'Permanent') return
    const recipients = type === 'Bounce' ? feedback.bouncedRecipients : feedback.complainedRecipients
    if (!Array.isArray(recipients)) throw new Error('Invalid SNS recipients')
    const addresses = recipients.map(entry => {
      const address = object(entry).emailAddress
      if (typeof address !== 'string') throw new Error('Invalid SNS recipient')
      return address
    })
    for (const address of addresses) await dependency(suppress(address, type === 'Bounce' ? 'bounce' : 'complaint'))
  }
}
