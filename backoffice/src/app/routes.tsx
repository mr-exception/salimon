import { lazy } from 'react'
import { useRouteError, type RouteObject } from 'react-router'
import { Allowed } from '@/entities/session'
import { SignOut } from '@/features/sign-out'
import { sections } from '@/shared/config/sections'
import { Failure, Page } from '@/shared/ui'
import { Shell } from '@/widgets/shell'

// Each page is its own file, loaded when somebody opens it.
const NotReadyPage = lazy(() => import('@/pages/not-ready'))
const NotFoundPage = lazy(() => import('@/pages/not-found'))

/** A page that breaks leaves the frame and the menu usable. */
function PageFailure() {
  return <Page title="This page has a problem"><Failure error={useRouteError()} onRetry={() => location.reload()} /></Page>
}

export const routes: RouteObject[] = [{
  element: <Shell actions={<SignOut />} />,
  children: [{
    errorElement: <PageFailure />,
    children: [
      ...sections.map(({ path, title, permission }) => ({ path, element: <Allowed permission={permission} title={title}><NotReadyPage title={title} /></Allowed> })),
      { path: '*', element: <NotFoundPage /> },
    ],
  }],
}]
