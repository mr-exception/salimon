import { createHash } from 'node:crypto'

/** JSON with sorted keys. Two equal values always have the same text, whoever wrote them and in whatever order.
 * 64-bit integers belong in decimal strings, because a number would round them. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    // `JSON.stringify` would write -0 as 0 and everything that is not finite as null.
    if (!Number.isFinite(value) || Object.is(value, -0)) throw Error('Number without a canonical form')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${Array.from(value, canonicalJson).join(',')}]`
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const entries = Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  throw Error('Value without a canonical form')
}

export const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** SHA-256 of the canonical text. The subject keeps the digests of different kinds of documents apart. */
export const canonicalDigest = (subject: 'record' | 'partition' | 'layer' | 'release' | 'recipe' | 'neighborhood', value: unknown) =>
  sha256(`salimon.universe.${subject}.v1\n${canonicalJson(value)}`)

export const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
/** Names of layers, releases, sources and models. */
export const isName = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value)
