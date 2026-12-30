// First, because the styles of the game build on these. As shared parts of the two pages below they would load after the game's.
import './ui/tokens.css'
import './ui/primitives.css'
import './ui/logo.css'
import './entry.css'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { previewApiOrigin } from './authPreview/config.ts'
import { previewPaths } from './authPreview/googleReturn.ts'
import { deviceSignals, isPhoneOrTablet } from './deviceGuard/device.ts'

const previewOrigin = previewPaths.includes(location.pathname) ? previewApiOrigin(import.meta.env.VITE_B1_PREVIEW_API_ORIGIN) : undefined

/** Loads only what the device shows: a phone or tablet gets nothing of the game, and a computer nothing of the page for them. */
async function page() {
  if (!previewOrigin && isPhoneOrTablet(deviceSignals())) {
    const { default: DeviceGuard } = await import('./deviceGuard/DeviceGuard.tsx')
    return <DeviceGuard />
  }
  const { default: Game } = await import('./Game.tsx')
  return <Game previewOrigin={previewOrigin} />
}

void page().then(root => ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><React.Suspense fallback={null}>{root}</React.Suspense></React.StrictMode>
))
