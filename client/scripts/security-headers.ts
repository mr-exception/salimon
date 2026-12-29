import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { previewApiOrigin } from '../src/authPreview/config.ts'

const turnstile = 'https://challenges.cloudflare.com'

export interface HeaderOptions {
  /** The exact HTTPS origins of Core that this build talks to. */
  readonly coreOrigins: readonly string[]
  /** Whether this build shows the Turnstile widget. */
  readonly turnstile?: boolean
  /** The browser only reports what the policy would block. For a trial, and never for a normal deployment. */
  readonly reportOnly?: boolean
}

/** The headers of every answer of the client's web server. The proxy in front adds only HSTS. */
export function securityHeaders({ coreOrigins, turnstile: widget = false, reportOnly = false }: HeaderOptions): readonly (readonly [string, string])[] {
  const core = [...new Set(coreOrigins)]
  // Only one plain host may enter the policy. A URL can hold `*` or a quote, which would add sources to it.
  if (!core.length || core.some(origin => previewApiOrigin(origin) !== origin || !/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(origin))) throw Error('The policy needs the exact HTTPS origin of Core')
  const policy = {
    'default-src': ["'none'"],
    'script-src': ["'self'", ...widget ? [turnstile] : []],
    'style-src': ["'self'"],
    'font-src': ["'self'"],
    // The game draws its sprites into blobs of its own.
    'img-src': ["'self'", 'blob:'],
    'connect-src': ["'self'", ...core, ...core.map(origin => origin.replace(/^https:/, 'wss:'))],
    ...widget && { 'frame-src': [turnstile] },
    'base-uri': ["'none'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  }
  return [
    [reportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy',
      Object.entries(policy).map(([name, sources]) => [name, ...sources].join(' ')).join('; ')],
    ['X-Content-Type-Options', 'nosniff'],
    ['X-Frame-Options', 'DENY'],
    ['Referrer-Policy', 'strict-origin-when-cross-origin'],
    ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()'],
  ]
}

/** Read the build variables of the client, so that the policy always fits the page that it is built with. */
export function deployedHeaders(env: Readonly<Record<string, string | undefined>>) {
  const mode = env.CLIENT_CSP_MODE || 'enforce'
  if (mode !== 'enforce' && mode !== 'report-only') throw Error('CLIENT_CSP_MODE must be enforce or report-only')
  const origins = [env.VITE_ONLINE_API_ORIGIN, env.VITE_B1_PREVIEW_API_ORIGIN].filter(Boolean).map(value => {
    const origin = previewApiOrigin(value)
    if (!origin) throw Error('The policy needs the exact HTTPS origin of Core')
    return origin
  })
  return securityHeaders({ coreOrigins: origins, turnstile: !!env.VITE_B1_TURNSTILE_SITE_KEY, reportOnly: mode === 'report-only' })
}

/** `always` covers error answers as well. */
export const nginxHeaders = (headers: ReturnType<typeof securityHeaders>) =>
  headers.map(([name, value]) => `add_header ${name} "${value}" always;\n`).join('')

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file] = process.argv.slice(2)
  if (!file) throw Error('Name the file to write')
  writeFileSync(file, nginxHeaders(deployedHeaders(process.env)))
}
