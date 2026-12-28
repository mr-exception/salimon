import { ConfigError, type CoreConfig } from '../config'
import { defaultMailRegion, resolveMailRegion, type MailRegion } from './region'
import { isMailTopic } from './sns'
import { isMailQueueUrl } from './sqs'

export type MailCommand = 'worker' | 'sns' | 'sqs'

const modes = ['mock', 'mailpit', 'ses'] as const

/** What a mail command needs from its environment. A refusal names the variable and never its value. */
export interface MailConfig {
  readonly mode: typeof modes[number]
  readonly region: MailRegion
  readonly payloadKey: Buffer
  readonly suppressionKey: Buffer
  readonly configurationSet: string
  readonly topic: string
  /** Only for `sqs`. */
  readonly queueUrl: string
  /** Only for `worker`. */
  readonly abuseKey: Buffer
  readonly mailpitPort: number
}

export function loadMailConfig(command: MailCommand, env: NodeJS.ProcessEnv, core: Pick<CoreConfig, 'mode'>): MailConfig {
  function key(variable: string) {
    const value = env[variable] ?? ''
    if (!/^[a-zA-Z0-9+/]{43}=$/.test(value)) throw new ConfigError(variable)
    return Buffer.from(value, 'base64')
  }
  const production = core.mode === 'production'
  const mode = modes.find(value => value === (env.MAIL_PROVIDER ?? (production ? '' : 'mock')))
  // Only SES reports bounces and complaints.
  if (!mode || (production || command !== 'worker') && mode !== 'ses') throw new ConfigError('MAIL_PROVIDER')
  const payloadKey = key('MAIL_PAYLOAD_KEY'), suppressionKey = key('MAIL_SUPPRESSION_KEY')
  if (payloadKey.equals(suppressionKey)) throw new ConfigError('MAIL_SUPPRESSION_KEY')

  const topic = env.SES_SNS_TOPIC_ARN ?? '', configurationSet = env.SES_CONFIGURATION_SET ?? '', queueUrl = env.SES_SQS_QUEUE_URL ?? ''
  let region: MailRegion = defaultMailRegion
  if (mode === 'ses') {
    try { region = resolveMailRegion(env.AWS_REGION) } catch { throw new ConfigError('AWS_REGION') }
    if (!isMailTopic(topic, region)) throw new ConfigError('SES_SNS_TOPIC_ARN')
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(configurationSet)) throw new ConfigError('SES_CONFIGURATION_SET')
  }
  if (command === 'sqs' && !isMailQueueUrl(queueUrl, region)) throw new ConfigError('SES_SQS_QUEUE_URL')

  let abuseKey = Buffer.alloc(0)
  if (command === 'worker') {
    abuseKey = key('AUTH_ABUSE_KEY')
    if (abuseKey.equals(payloadKey) || abuseKey.equals(suppressionKey)) throw new ConfigError('AUTH_ABUSE_KEY')
  }
  const mailpitPort = Number(env.MAILPIT_PORT ?? '1025')
  if (mode === 'mailpit' && (!Number.isInteger(mailpitPort) || mailpitPort < 1 || mailpitPort > 65535)) throw new ConfigError('MAILPIT_PORT')
  return { mode, region, payloadKey, suppressionKey, configurationSet, topic, queueUrl, abuseKey, mailpitPort }
}
