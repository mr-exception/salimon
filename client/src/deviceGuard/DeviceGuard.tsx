import { useEffect, useState } from 'react'
import { menuBackgrounds } from '../menu/backgrounds.ts'
import { Logo } from '../ui/Logo.tsx'
import { deviceGuardText as text } from '../ui/interfaceText.ts'
import { countdown, mobileSupportTarget } from './countdown.ts'
import '../ui/tokens.css'
import '../menu/palette.css'
import './deviceGuard.css'

/** Reads the clock again at every full second, and at once when the player comes back to the tab. */
function useCountdown() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now(), { ended, next } = countdown(time)
      setNow(time)
      if (!ended) timer = setTimeout(refresh, next)
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    addEventListener('pageshow', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      removeEventListener('pageshow', refresh)
    }
  }, [])
  return countdown(now)
}

/** The whole page on a phone or a tablet. It asks Core for nothing and offers no way into the game. */
export default function DeviceGuard() {
  const reading = useCountdown()
  return <main className="expedition-ui device-guard">
    <header className="device-guard__hero">
      <div className="device-guard__picture" aria-hidden="true" style={{ backgroundImage: `url("${menuBackgrounds.authentication.image}")` }} />
      <Logo />
    </header>
    <div className="device-guard__content">
      <svg className="device-guard__laptop" viewBox="0 0 64 44" aria-hidden="true"><path d="M12 4h40a3 3 0 0 1 3 3v26H9V7a3 3 0 0 1 3-3ZM3 33h58v2a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5ZM27 33v2h10v-2" /></svg>
      <h1>{text.title}</h1>
      <p>{text.explanation}</p>
      <hr />
      {/* Only the change at the end is announced, never the seconds. */}
      <h2 aria-live="polite">{reading.ended ? text.pending : text.coming}</h2>
      <p className="device-guard__date">{reading.ended && text.planned} <time dateTime={mobileSupportTarget}>{text.date}</time></p>
      {!reading.ended && <div className="device-guard__countdown" role="timer" aria-live="off" aria-label={text.countdown}>
        {(['days', 'hours', 'minutes', 'seconds'] as const).map(unit => <div key={unit}><strong>{reading[unit]}</strong> <span>{text[unit]}</span></div>)}
      </div>}
      <p className="device-guard__footer">{text.footer}</p>
    </div>
  </main>
}
