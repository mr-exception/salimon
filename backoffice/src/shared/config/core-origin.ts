/** Core's exact public origin. A deployed site needs HTTPS, and only a local Core may go without it. */
export function parseCoreOrigin(value: string | undefined) {
  if (!value) throw Error('Set VITE_CORE_ORIGIN to the public origin of Core')
  let url: URL
  try { url = new URL(value) } catch { throw Error('VITE_CORE_ORIGIN is not an address') }
  if (value !== url.origin && value !== url.origin + '/') throw Error('VITE_CORE_ORIGIN must be an origin without a path, a query or credentials')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw Error('VITE_CORE_ORIGIN must use HTTPS')
  return url.origin
}
