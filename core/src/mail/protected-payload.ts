import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export function protectedPayload(key: Buffer) {
  if (key.length !== 32) throw new Error('Invalid payload key')
  return {
    seal(binding: string, value: unknown) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(Buffer.from(binding))
      return Buffer.concat([nonce, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]).toString('base64')
    },
    open<T>(binding: string, value: string): T {
      const bytes = Buffer.from(value, 'base64')
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)).setAAD(Buffer.from(binding))
      cipher.setAuthTag(bytes.subarray(-16))
      return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString())
    },
  }
}
