import type { DynamicModule } from '@nestjs/common'
import { utcClock } from '../accounts/lifecycle'
import { AdminGuard } from './access'
import { ACCOUNT_READER, accountReader, ADMIN_AUDIT, AdminAccountsController } from './accounts'
import { adminAudit } from './audit'
import { AdminAuditController, AUDIT_READER, auditReader } from './audit-log'
import { AdminCharactersController, CHARACTER_READER, characterReader, type Live } from './characters'
import type { HealthSources } from '../health-log'
import { AdminSystemController, SYSTEM_READER, systemReader } from './system'
import { openCelestialCatalog } from '../world/catalog'
import { databaseWorlds } from '../world/planet-migration'
import { databaseDocuments } from '../world/stored-worlds'
import { StaffAuthController, STAFF_SESSIONS } from './auth-controller'
import { AdminBodiesController, AdminPublicationsController, CELESTIAL_READER, celestialReader } from './celestial'
import { AdminAccountCommandsController, AdminStaffController, STAFF_COMMANDS, staffCommands, type AccountRepository } from './commands'
import { AdminDashboardController, DASHBOARD_READER, dashboardReader } from './dashboard'
import { AdminInventoriesController, INVENTORY_READER, inventoryReader } from './inventories'
import { AdminMailController, MAIL_READER, mailReader } from './mail'
import { AdminPodsController, POD_READER, podReader } from './pods'
import { AdminUniverseController, UNIVERSE_READER, universeReader } from './universe'
import { SHIP_READER, shipReader, AdminShipsController } from './ships'
import { staffSessions, type StaffSessionOptions } from './sessions'

export interface AdminOptions extends StaffSessionOptions {
  /** Whose accounts the commands change. */
  readonly accounts: AccountRepository
  /** Absent without a simulation. */
  readonly live?: Live
  /** What this Core knows about itself. */
  readonly health?: HealthSources
  /** Only a test gives another one. */
  readonly catalog?: () => ReturnType<typeof openCelestialCatalog>
}

/** The administration of one Core: its routes, and the guard that stands before all of them. */
export async function adminModule(options: AdminOptions): Promise<Required<Pick<DynamicModule, 'controllers' | 'providers'>> & { guard: AdminGuard; origin: string }> {
  const sessions = await staffSessions(options)
  const { records } = options.repository, live = options.live ?? (() => null)
  const system = systemReader(options.health ?? { database: async () => { throw Error('No source') }, mail: () => ({}) })
  // The planets that the database was set up for, as in the game. Core has to stop for a change of them.
  const celestial = celestialReader(options.catalog ?? (async () => openCelestialCatalog(await databaseWorlds(records), databaseDocuments(records))))
  const audit = adminAudit(options.repository, options.clock ?? utcClock)
  return {
    origin: options.config.origin,
    guard: new AdminGuard(sessions, audit, options.config.origin),
    controllers: [StaffAuthController, AdminAccountsController, AdminCharactersController, AdminShipsController,
      AdminInventoriesController, AdminPodsController, AdminBodiesController, AdminPublicationsController, AdminUniverseController, AdminSystemController, AdminMailController, AdminDashboardController, AdminAuditController,
      ...options.config.commands ? [AdminAccountCommandsController, AdminStaffController] : []],
    providers: [{ provide: STAFF_SESSIONS, useValue: sessions }, { provide: ADMIN_AUDIT, useValue: audit },
      { provide: ACCOUNT_READER, useValue: accountReader(records) }, { provide: CHARACTER_READER, useValue: characterReader(records, live) },
      { provide: SHIP_READER, useValue: shipReader(records, live) }, { provide: INVENTORY_READER, useValue: inventoryReader(records) }, { provide: POD_READER, useValue: podReader(records, live) },
      { provide: CELESTIAL_READER, useValue: celestial }, { provide: UNIVERSE_READER, useValue: universeReader(records, () => options.health?.simulation?.starts, options.clock) }, { provide: MAIL_READER, useValue: mailReader(records) },
      { provide: SYSTEM_READER, useValue: system }, { provide: DASHBOARD_READER, useValue: dashboardReader(records, live, system, celestial.startingPlanets, () => options.health?.simulation?.startingRegions, options.clock) }, { provide: AUDIT_READER, useValue: auditReader(records) },
      ...options.config.commands ? [{ provide: STAFF_COMMANDS, useValue: staffCommands(options.accounts, options.repository, options.clock) }] : []],
  }
}
