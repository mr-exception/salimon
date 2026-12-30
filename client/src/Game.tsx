import React from 'react'
import { previewApiOrigin } from './authPreview/config.ts'
import OnlinePlay from './online/OnlinePlay.tsx'
import './styles.css'

const AccountPreview = React.lazy(() => import('./authPreview/AccountPreview.tsx'))

/** The account preview at its own addresses. Every other address opens the online game. The local one exists only in `tests/offline`. */
export default function Game({ previewOrigin }: { previewOrigin: string | undefined }) {
  return previewOrigin ? <AccountPreview origin={previewOrigin} /> : <OnlinePlay origin={previewApiOrigin(import.meta.env.VITE_ONLINE_API_ORIGIN)} />
}
