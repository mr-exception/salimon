export function previewApiOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && (value === url.origin || value === url.origin + '/')) return url.origin
  } catch {
    return undefined
  }
}
