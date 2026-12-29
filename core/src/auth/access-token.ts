import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { utcClock, type Clock } from '../accounts/lifecycle'

const lifetime = 6 * 60 * 60
const validId = (value: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(value)

function validKey(key: KeyObject) {
  return key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048
}

export function accessTokens(config: {
  issuer: string; audience: string; activeKeyId: string; privateKey: string; publicKeys: ReadonlyMap<string, string>
}, clock: Clock = utcClock) {
  if (!config.issuer || !config.audience || !validId(config.activeKeyId)) throw new Error('Invalid access token configuration')
  const signer = createPrivateKey(config.privateKey)
  const keys = new Map<string, KeyObject>()
  for (const [id, pem] of config.publicKeys) {
    const key = createPublicKey(pem)
    if (!validId(id) || !validKey(key)) throw new Error('Invalid access token key')
    keys.set(id, key)
  }
  if (!validKey(signer) || !keys.get(config.activeKeyId)?.equals(createPublicKey(signer))) {
    throw new Error('Invalid access token signing key')
  }
  return {
    sign(accountId: string, sessionId: string) {
      if (!validId(accountId) || !validId(sessionId)) throw new Error('Invalid access token subject')
      return jwt.sign({ sid: sessionId, iat: Math.floor(+clock.now() / 1000) }, signer, {
        algorithm: 'RS256', keyid: config.activeKeyId, issuer: config.issuer, audience: config.audience,
        subject: accountId, expiresIn: lifetime,
      })
    },
    verify(token: string) {
      try {
        if (typeof token !== 'string' || token.length > 8192) return null
        const decoded = jwt.decode(token, { complete: true })
        const key = decoded?.header.kid ? keys.get(decoded.header.kid) : undefined
        if (!key || decoded?.header.alg !== 'RS256') return null
        const payload = jwt.verify(token, key, {
          algorithms: ['RS256'], clockTimestamp: Math.floor(+clock.now() / 1000), issuer: config.issuer, audience: config.audience, maxAge: lifetime,
        })
        if (typeof payload === 'string' || typeof payload.exp !== 'number' || typeof payload.sub !== 'string' ||
          !validId(payload.sub) || typeof payload.sid !== 'string' || !validId(payload.sid)) return null
        return { accountId: payload.sub, sessionId: payload.sid, expiresAt: payload.exp * 1000 }
      } catch { return null }
    },
  }
}
