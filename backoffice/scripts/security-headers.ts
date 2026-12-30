import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseCoreOrigin } from '../src/shared/config/core-origin.ts'

/** The style library makes one empty `<style>` element and fills it by script, which the policy allows only with the hash of an empty text. No style in the page itself can use it. */
const emptyStyle = "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='"

/** The headers of every answer of the site's web server. The proxy in front adds only HSTS. */
export function securityHeaders(coreOrigin: string): readonly (readonly [string, string])[] {
  const core = parseCoreOrigin(coreOrigin)
  // A host with `*` or a quote would add sources to the policy.
  if (!/^https?:\/\/(?:[a-z0-9.-]+|\[::1\])(?::\d+)?$/.test(core)) throw Error('The policy needs the exact origin of Core')
  const policy = {
    'default-src': "'none'", 'script-src': "'self'", 'style-src': `'self' ${emptyStyle}`, 'img-src': "'self' data:", 'connect-src': core, 'base-uri': "'none'", 'form-action': "'none'", 'frame-ancestors': "'none'",
  }
  return [
    ['Content-Security-Policy', Object.entries(policy).map(([name, sources]) => `${name} ${sources}`).join('; ')],
    ['X-Content-Type-Options', 'nosniff'], ['X-Frame-Options', 'DENY'], ['Referrer-Policy', 'no-referrer'], ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()'],
    ['Cross-Origin-Opener-Policy', 'same-origin'], ['X-Robots-Tag', 'noindex, nofollow'],
  ]
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file] = process.argv.slice(2)
  if (!file) throw Error('Name the file to write')
  // `always` covers error answers as well.
  writeFileSync(file, securityHeaders(process.env.VITE_CORE_ORIGIN ?? '').map(([name, value]) => `add_header ${name} "${value}" always;\n`).join(''))
}
