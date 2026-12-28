import React from 'react'
import ReactDOM from 'react-dom/client'
import { previewApiOrigin } from './authPreview/config.ts'
import { previewPaths } from './authPreview/googleReturn.ts'
import OnlinePlay from './online/OnlinePlay.tsx'
import './styles.css'

const previewOrigin = previewApiOrigin(import.meta.env.VITE_B1_PREVIEW_API_ORIGIN)
const AccountPreview = React.lazy(() => import('./authPreview/AccountPreview.tsx'))
// Every other address opens the online game. The local one exists only in `tests/offline`.
const root = previewPaths.includes(location.pathname) && previewOrigin ? <AccountPreview origin={previewOrigin} />
  : <OnlinePlay origin={previewApiOrigin(import.meta.env.VITE_ONLINE_API_ORIGIN)} />

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><React.Suspense fallback={null}>{root}</React.Suspense></React.StrictMode>
)
