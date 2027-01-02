import { lazy, type ReactNode } from 'react'
import { useRouteError, type RouteObject } from 'react-router'
import { Allowed } from '@/entities/session'
import { SignOut } from '@/features/sign-out'
import { sections, type SectionPath } from '@/shared/config/sections'
import { Failure, Page } from '@/shared/ui'
import { Shell } from '@/widgets/shell'

// Each page is its own file, loaded when somebody opens it.
const AccountsPage = lazy(() => import('@/pages/accounts'))
const AccountPage = lazy(() => import('@/pages/account'))
const AccountSessionsPage = lazy(() => import('@/pages/account-sessions'))
const CharactersPage = lazy(() => import('@/pages/characters'))
const CharacterPage = lazy(() => import('@/pages/character'))
const ShipsPage = lazy(() => import('@/pages/ships'))
const ShipPage = lazy(() => import('@/pages/ship'))
const InventoriesPage = lazy(() => import('@/pages/inventories'))
const InventoryPage = lazy(() => import('@/pages/inventory'))
const StasisPodsPage = lazy(() => import('@/pages/stasis-pods'))
const StasisPodPage = lazy(() => import('@/pages/stasis-pod'))
const CelestialBodiesPage = lazy(() => import('@/pages/celestial-bodies'))
const CelestialBodyPage = lazy(() => import('@/pages/celestial-body'))
const WorldPublicationsPage = lazy(() => import('@/pages/world-publications'))
const UniversePage = lazy(() => import('@/pages/universe'))
const UniverseImportsPage = lazy(() => import('@/pages/universe-imports'))
const UniverseQuarantinePage = lazy(() => import('@/pages/universe-quarantine'))
const UniverseBodiesPage = lazy(() => import('@/pages/universe-bodies'))
const UniverseBodyPage = lazy(() => import('@/pages/universe-body'))
const UniversePlanetsPage = lazy(() => import('@/pages/universe-planets'))
const UniversePreparationsPage = lazy(() => import('@/pages/universe-preparations'))
const SystemPage = lazy(() => import('@/pages/system'))
const MailPage = lazy(() => import('@/pages/mail'))
const AuditPage = lazy(() => import('@/pages/audit-logs'))
const StaffPage = lazy(() => import('@/pages/staff'))
const DashboardPage = lazy(() => import('@/pages/dashboard'))
const NotFoundPage = lazy(() => import('@/pages/not-found'))

const pages: Record<SectionPath, ReactNode> = {
  '/': <DashboardPage />, '/accounts': <AccountsPage />, '/characters': <CharactersPage />, '/ships': <ShipsPage />, '/inventories': <InventoriesPage />,
  '/stasis-pods': <StasisPodsPage />, '/celestial-bodies': <CelestialBodiesPage />, '/universe': <UniversePage />, '/system': <SystemPage />, '/mail': <MailPage />, '/audit-logs': <AuditPage />, '/staff': <StaffPage />,
}

/** A page that breaks leaves the frame and the menu usable. */
function PageFailure() {
  return <Page title="This page has a problem"><Failure error={useRouteError()} onRetry={() => location.reload()} /></Page>
}

export const routes: RouteObject[] = [{
  element: <Shell actions={<SignOut />} />,
  children: [{
    errorElement: <PageFailure />,
    children: [
      ...sections.map(({ path, title, permission }) => ({ path, element: <Allowed permission={permission} title={title}>{pages[path]}</Allowed> })),
      { path: '/accounts/:id', element: <Allowed permission="accounts.read" title="Account"><AccountPage /></Allowed> },
      { path: '/accounts/:id/sessions', element: <Allowed permission="sessions.read" title="Sessions"><AccountSessionsPage /></Allowed> },
      { path: '/characters/:id', element: <Allowed permission="characters.read" title="Character"><CharacterPage /></Allowed> },
      { path: '/ships/:id', element: <Allowed permission="ships.read" title="Ship"><ShipPage /></Allowed> },
      { path: '/inventories/:id', element: <Allowed permission="inventories.read" title="Inventory"><InventoryPage /></Allowed> },
      { path: '/stasis-pods/:id', element: <Allowed permission="pods.read" title="Stasis Pod"><StasisPodPage /></Allowed> },
      { path: '/celestial-bodies/:id', element: <Allowed permission="world.read" title="Celestial body"><CelestialBodyPage /></Allowed> },
      { path: '/world-publications', element: <Allowed permission="world.read" title="World publications"><WorldPublicationsPage /></Allowed> },
      { path: '/universe/imports', element: <Allowed permission="world.read" title="Imports"><UniverseImportsPage /></Allowed> },
      { path: '/universe/quarantine', element: <Allowed permission="world.read" title="Records set aside"><UniverseQuarantinePage /></Allowed> },
      { path: '/universe/bodies', element: <Allowed permission="world.read" title="Bodies of the universe"><UniverseBodiesPage /></Allowed> },
      { path: '/universe/bodies/:id', element: <Allowed permission="world.read" title="Body of the universe"><UniverseBodyPage /></Allowed> },
      { path: '/universe/planets', element: <Allowed permission="world.read" title="Prepared planets"><UniversePlanetsPage /></Allowed> },
      { path: '/universe/preparations', element: <Allowed permission="world.read" title="Preparations"><UniversePreparationsPage /></Allowed> },
      { path: '*', element: <NotFoundPage /> },
    ],
  }],
}]
