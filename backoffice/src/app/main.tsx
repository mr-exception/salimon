import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { createApiClient, createQueryClient } from '@/shared/api'
import { parseCoreOrigin } from '@/shared/config/core-origin'
import { Providers } from './providers'
import { routes } from './routes'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Providers api={createApiClient(parseCoreOrigin(import.meta.env.VITE_CORE_ORIGIN))} queries={createQueryClient()}>
      <RouterProvider router={createBrowserRouter(routes)} />
    </Providers>
  </StrictMode>,
)
