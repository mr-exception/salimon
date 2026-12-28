const { execFileSync } = require('node:child_process')
const { createHash, randomUUID, sign } = require('node:crypto')
const { once } = require('node:events')
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')

const account = '123456789012'

/** SES, SNS and SQS on the loopback interface. A process that requires `preload` runs the real AWS SDK, and its HTTPS requests end here. */
async function fakeAws(t, region) {
  const directory = await mkdtemp(join(tmpdir(), 'core-fake-aws-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const keyFile = join(directory, 'key.pem')
  const certificateFile = join(directory, 'certificate.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=sns.fixture.invalid', '-days', '1',
    '-keyout', keyFile, '-out', certificateFile], { stdio: 'ignore' })
  const privateKey = await readFile(keyFile, 'utf8')
  const certificate = await readFile(certificateFile, 'utf8')

  const topic = `arn:aws:sns:${region}:${account}:fixture`
  const certificateUrl = `https://sns.${region}.amazonaws.com/SimpleNotificationService-abc123.pem`
  const queue = new Map()
  /** What SQS was asked. */
  const requests = []
  /** What SES was asked to send. */
  const sent = []
  const faults = {
    /** How many certificate downloads fail. */
    certificates: 0,
    /** Awaited before a message is deleted. */
    holdDelete: null,
    /** Awaited before a mail is accepted. */
    holdSend: null,
    /** The error names that the services answer instead of working. */
    ses: null, sqs: null,
    /** How long an empty queue waits. */
    waitMs: 50,
  }
  function publish(event, change = {}) {
    const value = {
      Type: 'Notification', TopicArn: topic, MessageId: randomUUID(), Timestamp: new Date().toISOString(),
      Message: JSON.stringify(event), SignatureVersion: '2', SigningCertURL: certificateUrl,
    }
    const canonical = ['Message', 'MessageId', 'Timestamp', 'TopicArn', 'Type'].map(key => `${key}\n${value[key]}\n`).join('')
    value.Signature = sign('RSA-SHA256', Buffer.from(canonical), privateKey).toString('base64')
    const id = randomUUID()
    const body = JSON.stringify({ ...value, ...change })
    queue.set(id, { body, visible: true, receives: 0 })
    return { id, body }
  }
  const bounce = (...addresses) => ({ eventType: 'Bounce', bounce: { bounceType: 'Permanent',
    bouncedRecipients: addresses.map(emailAddress => ({ emailAddress })) } })

  function refuse(response, status, name) {
    response.writeHead(status, { 'content-type': 'application/json', 'x-amzn-errortype': name })
    response.end(JSON.stringify({ __type: name, message: 'refused ' + account }))
  }
  const server = createServer(async (request, response) => {
    if (request.url === '/certificate') {
      if (faults.certificates-- > 0) response.statusCode = 503
      return response.end(certificate)
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const input = JSON.parse(Buffer.concat(chunks))
    if (request.url === '/v2/email/outbound-emails') {
      if (faults.ses) return refuse(response, 429, faults.ses)
      sent.push(input)
      await faults.holdSend?.()
      response.setHeader('content-type', 'application/json')
      return response.end(JSON.stringify({ MessageId: randomUUID() }))
    }
    const action = request.headers['x-amz-target']
    requests.push({ action, input, host: request.headers.host, authorization: request.headers.authorization })
    if (faults.sqs) return refuse(response, 400, faults.sqs)
    response.setHeader('content-type', 'application/x-amz-json-1.0')
    if (action === 'AmazonSQS.ReceiveMessage') {
      const ready = [...queue].filter(([, message]) => message.visible).slice(0, input.MaxNumberOfMessages)
      if (!ready.length) await delay(faults.waitMs, undefined, { ref: false })
      return response.end(JSON.stringify({ Messages: ready.map(([id, message]) => {
        message.visible = false
        return { MessageId: id, ReceiptHandle: id, Body: message.body,
          MD5OfBody: createHash('md5').update(message.body).digest('hex'),
          Attributes: { ApproximateReceiveCount: String(++message.receives) } }
      }) }))
    }
    const message = queue.get(input.ReceiptHandle)
    if (action === 'AmazonSQS.DeleteMessage') {
      if (faults.holdDelete) await faults.holdDelete(input.ReceiptHandle)
      if (!request.socket.destroyed) queue.delete(input.ReceiptHandle)
    } else if (action === 'AmazonSQS.ChangeMessageVisibility') {
      // Redeliver at once instead of waiting. The third receive stands in for the redrive policy.
      if (message.receives < 3) message.visible = true
      else message.deadLettered = true
    } else assert.fail('Unexpected SQS action ' + action)
    response.end('{}')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const port = server.address().port

  const preload = join(directory, 'transport.cjs')
  await writeFile(preload, `
    const http = require('node:http')
    const https = require('node:https')
    https.request = (options, callback) => http.request({ ...options, protocol: 'http:', agent: undefined,
      host: '127.0.0.1', hostname: '127.0.0.1', port: ${port},
      headers: { ...options.headers, host: options.hostname ?? options.host } }, callback)
    const load = globalThis.fetch
    globalThis.fetch = (url, options) => {
      if (new URL(url).hostname === '127.0.0.1') return load(url, options)
      if (String(url) !== ${JSON.stringify(certificateUrl)}) throw Error('Unexpected certificate request')
      return load('http://127.0.0.1:${port}/certificate', options)
    }
  `)
  const env = { AWS_REGION: region, SES_CONFIGURATION_SET: 'fixture', SES_SNS_TOPIC_ARN: topic,
    SES_SQS_QUEUE_URL: `https://sqs.${region}.amazonaws.com/${account}/fixture-queue`,
    AWS_ACCESS_KEY_ID: 'fixture-access', AWS_SECRET_ACCESS_KEY: 'fixture-secret-value' }
  return { env, directory, preload, queue, requests, sent, faults, publish, bounce,
    /** What no log may contain. */
    secrets: ['example.test', 'fixture-secret-value', 'fixture-access', account, 'SigningCertURL'] }
}

module.exports = { fakeAws }
