import { useEffect, useRef, useState } from 'react'

interface TurnstileApi {
  render: (element: HTMLElement, options: { sitekey: string; action: string; callback: (token: string) => void;
    'expired-callback': () => void; 'error-callback': () => void }) => string
  remove: (id: string) => void
  reset: (id: string) => void
}
const widgetWindow = window as Window & { turnstile?: TurnstileApi }
let widgetLoad: Promise<TurnstileApi> | undefined
function loadWidget() {
  return widgetLoad ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.onload = () => {
      if (widgetWindow.turnstile) resolve(widgetWindow.turnstile)
      else { script.remove(); widgetLoad = undefined; reject(Error('Verification unavailable')) }
    }
    script.onerror = () => { script.remove(); widgetLoad = undefined; reject(Error('Verification unavailable')) }
    document.head.append(script)
  })
}

export const turnstileSiteKey = import.meta.env.VITE_B1_TURNSTILE_SITE_KEY as string | undefined

export function useTurnstile(action?: 'register' | 'oidc' | 'login') {
  const element = useRef<HTMLDivElement>(null)
  const widget = useRef<{ api: TurnstileApi; id: string } | undefined>(undefined)
  const [token, setToken] = useState('')
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const mount = element.current
    if (!turnstileSiteKey || !action || !mount) return
    const sitekey = turnstileSiteKey
    let active = true
    void loadWidget().then(api => {
      if (!active) return
      const id = api.render(mount, { sitekey, action,
        callback: value => { if (active) { setToken(value); setError(false) } },
        'expired-callback': () => { if (active) setToken('') },
        'error-callback': () => { if (active) { setToken(''); setError(true) } } })
      widget.current = { api, id }
    }).catch(() => { if (active) setError(true) })
    return () => {
      active = false
      if (widget.current) widget.current.api.remove(widget.current.id)
      widget.current = undefined
    }
  }, [action, attempt])

  function reset() {
    setToken('')
    setError(false)
    setAttempt(value => value + 1)
  }
  return { element, token, error, reset }
}
