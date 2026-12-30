import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { endSession } from '@/entities/session'
import { createApiClient, createQueryClient } from '@/shared/api'
import { parseCoreOrigin } from '@/shared/config/core-origin'
import { Providers } from './providers'
import { routes } from './routes'
import { SessionGate } from './session-gate'

const router = createBrowserRouter(routes)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Providers api={createApiClient(parseCoreOrigin(import.meta.env.VITE_CORE_ORIGIN))} queries={createQueryClient(endSession)}>
      <SessionGate><RouterProvider router={router} /></SessionGate>
    </Providers>
  </StrictMode>,
)
