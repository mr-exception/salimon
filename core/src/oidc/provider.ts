import { createPublicKey, type JsonWebKey, type KeyObject } from 'node:crypto'
import jwt from 'jsonwebtoken'

export interface OidcProvider {
  issuer: string
  issuerAliases?: string[]
  clientId: string
  authorizationEndpoint: string
  exchange(input: { code: string; verifier: string; redirectUri: string }): Promise<string>
  signingKey(keyId: string): Promise<KeyObject>
  trustsEmail(email: string, hostedDomain: unknown): boolean
}

export function googleProvider(clientId: string, clientSecret: string, request: typeof fetch = fetch): OidcProvider {
  if (!clientId.trim() || !clientSecret.trim()) throw new Error('Invalid Google configuration')
  const requestOptions = () => ({ redirect: 'error' as const, signal: AbortSignal.timeout(5000) })
  return {
    issuer: 'https://accounts.google.com',
    issuerAliases: ['accounts.google.com'],
    clientId,
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    async exchange({ code, verifier, redirectUri }) {
      const response = await request('https://oauth2.googleapis.com/token', {
        ...requestOptions(), method: 'POST', body: new URLSearchParams({
          grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
          client_id: clientId, client_secret: clientSecret,
        }),
      })
      if (!response.ok) throw new Error('OIDC exchange failed')
      const result = await response.json() as { id_token?: unknown }
      if (typeof result.id_token !== 'string') throw new Error('Invalid OIDC exchange')
      return result.id_token
    },
    async signingKey(keyId) {
      const response = await request('https://www.googleapis.com/oauth2/v3/certs', requestOptions())
      if (!response.ok) throw new Error('OIDC signing keys unavailable')
      const { keys } = await response.json() as { keys: Array<JsonWebKey & { kid: string; alg?: string; use?: string }> }
      const match = keys.filter(key => key.kid === keyId && key.kty === 'RSA' && key.alg === 'RS256' && key.use === 'sig')
      if (match.length !== 1 || !match[0]) throw new Error('Unknown OIDC signing key')
      return createPublicKey({ key: match[0], format: 'jwk' })
    },
    trustsEmail(email, hostedDomain) {
      const domain = email.split('@')[1]
      return domain === 'gmail.com' || (typeof hostedDomain === 'string' && hostedDomain.toLowerCase() === domain)
    },
  }
}

export async function verifyIdentity(provider: OidcProvider, token: string, nonce: string, now: Date) {
  if (token.length > 16_384) throw new Error('Invalid OIDC token size')
  const decoded = jwt.decode(token, { complete: true })
  const kid = decoded?.header.kid
  if (decoded?.header.alg !== 'RS256' || typeof kid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(kid)) {
    throw new Error('Invalid OIDC header')
  }
  const key = await provider.signingKey(kid)
  const seconds = Math.floor(+now / 1000)
  const claims = jwt.verify(token, key, {
    issuer: [provider.issuer, ...provider.issuerAliases ?? []], audience: provider.clientId,
    algorithms: ['RS256'], clockTimestamp: seconds,
  })
  if (typeof claims === 'string' || claims.nonce !== nonce || !Number.isSafeInteger(claims.exp) ||
      typeof claims.iat !== 'number' || !Number.isSafeInteger(claims.iat) || claims.iat > seconds ||
      claims.aud !== provider.clientId || (claims.azp !== undefined && claims.azp !== provider.clientId) ||
      typeof claims.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(claims.sub)) throw new Error('Invalid OIDC claims')
  const email = typeof claims.email === 'string' ? claims.email : null
  return { subject: claims.sub, email, verified: claims.email_verified === true || claims.email_verified === 'true', hostedDomain: claims.hd }
}
