import React from 'react'
import { previewApiOrigin } from './authPreview/config.ts'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import './styles.css'
import { ExpeditionShell } from './ExpeditionShell.tsx'
import { TopDownView } from './TopDownView'

const params = new URLSearchParams(location.search)
const scene = params.get('scene')
const developerFixture = import.meta.env.DEV && ['flightFixture', 'powerFixture', 'view'].some(key => params.has(key))
const previewOrigin = previewApiOrigin(import.meta.env.VITE_B1_PREVIEW_API_ORIGIN)
const AccountPreview = React.lazy(() => import('./authPreview/AccountPreview.tsx'))
const OnlinePlay = React.lazy(() => import('./online/OnlinePlay.tsx'))
const root = location.pathname === '/online' ? <OnlinePlay origin={previewApiOrigin(import.meta.env.VITE_ONLINE_API_ORIGIN)} /> : location.pathname === '/account-preview' && previewOrigin ? <AccountPreview origin={previewOrigin} /> : scene === 'radar' ? <App /> : import.meta.env.DEV && scene === 'top-down'
  ? <TopDownView />
  : <ExpeditionShell direct={scene === 'expedition' || developerFixture} />

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><React.Suspense fallback={null}>{root}</React.Suspense></React.StrictMode>
)
