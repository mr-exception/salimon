import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2'
import nodemailer from 'nodemailer'
import { defaultMailRegion, resolveMailRegion, type MailRegion } from './region'

const sender = 'Salimon <noreply@salimon.net>'

export interface Message {
  id: string
  to: string
  subject: string
  text: string
  html: string
}

export interface MailProvider {
  send(message: Message, signal: AbortSignal): Promise<string>
  /** Closes the connections that the provider opened itself. Whoever opened the provider calls this. */
  close?(): void
}

export class PermanentMailFailure extends Error {
  constructor(options?: ErrorOptions) { super('Permanent mail failure', options) }
}

export class MockMailProvider implements MailProvider {
  constructor(private readonly deliver: MailProvider['send'] = async message => message.id) {}
  send(message: Message, signal: AbortSignal) { return this.deliver(message, signal) }
}

export function mailpitProvider(port = 1025): MailProvider {
  const smtp = nodemailer.createTransport({
    host: '127.0.0.1', port, ignoreTLS: true, connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 5000,
  })
  return {
    async send(message, signal) {
      signal.throwIfAborted()
      const { to, subject, text, html } = message
      return (await smtp.sendMail({ from: sender, to: { name: '', address: to }, subject, text, html })).messageId
    },
  }
}

// Keep all retries visible in the durable outbox.
export function sesProvider(configurationSet: string,
  client?: Pick<SESv2Client, 'send'>,
  region: MailRegion = defaultMailRegion,
): MailProvider {
  const validatedRegion = resolveMailRegion(region)
  const own = client ? undefined : new SESv2Client({ region: validatedRegion, maxAttempts: 1 })
  const transport = client ?? own!
  return {
    close: () => own?.destroy(),
    async send(message, signal) {
      try {
        const result = await transport.send(new SendEmailCommand({
          FromEmailAddress: sender,
          ConfigurationSetName: configurationSet,
          Destination: { ToAddresses: [message.to] },
          EmailTags: [{ Name: 'outbox_id', Value: message.id }],
          Content: { Simple: {
            Subject: { Data: message.subject, Charset: 'UTF-8' },
            Body: { Text: { Data: message.text, Charset: 'UTF-8' }, Html: { Data: message.html, Charset: 'UTF-8' } },
          } },
        }), { abortSignal: signal })
        if (!result.MessageId) throw new Error('Missing mail provider acknowledgement')
        return result.MessageId
      } catch (error) {
        if (error instanceof Error && ['MessageRejected', 'BadRequestException'].includes(error.name)) {
          throw new PermanentMailFailure({ cause: error })
        }
        throw error
      }
    },
  }
}
