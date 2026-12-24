import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from '../../src/App.tsx'
import { ExpeditionShell } from '../../src/ExpeditionShell.tsx'
import { TopDownView } from '../../src/TopDownView.tsx'
import '../../src/styles.css'

/** The local game with saves in the browser, for development and tests only. */
const params = new URLSearchParams(location.search)
const scene = params.get('scene')
const developerFixture = import.meta.env.DEV && ['flightFixture', 'powerFixture', 'view'].some(key => params.has(key))
const root = scene === 'radar' ? <App /> : import.meta.env.DEV && scene === 'top-down' ? <TopDownView />
  : <ExpeditionShell direct={scene === 'expedition' || developerFixture} />

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode>{root}</React.StrictMode>)
