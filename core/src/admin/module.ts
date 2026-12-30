import type { DynamicModule } from '@nestjs/common'
import { utcClock } from '../accounts/lifecycle'
import { AdminGuard } from './access'
import { adminAudit } from './audit'
import { StaffAuthController, STAFF_SESSIONS } from './auth-controller'
import { staffSessions, type StaffSessionOptions } from './sessions'

export type AdminOptions = StaffSessionOptions

/** The administration of one Core: its routes, and the guard that stands before all of them. */
export async function adminModule(options: AdminOptions): Promise<Required<Pick<DynamicModule, 'controllers' | 'providers'>> & { guard: AdminGuard; origin: string }> {
  const sessions = await staffSessions(options)
  return {
    origin: options.config.origin,
    guard: new AdminGuard(sessions, adminAudit(options.repository, options.clock ?? utcClock), options.config.origin),
    controllers: [StaffAuthController],
    providers: [{ provide: STAFF_SESSIONS, useValue: sessions }],
  }
}
