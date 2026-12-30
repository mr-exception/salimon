import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, HttpException, Inject, Param, Post, Query, Res } from '@nestjs/common'
import type { ClientSession } from 'mongoose'
import { utcClock, type Clock } from '../accounts/lifecycle'
import type { openAccountRepository } from '../accounts/repository'
import { accountAccess } from '../sessions/service'
import { Admin, adminFailure, available, requestIdOf, Staff } from './access'
import { adminAudit, type AuditEvent, type AuditOutcome } from './audit'
import { changeStaff } from './members'
import { staffRoles, type StaffRole } from './permissions'
import { listQuery, readPage, recordId, time } from './read'
import type { AdminRepository } from './repository'
import type { StaffSession } from './sessions'

type Response = Parameters<typeof available>[0]
export type AccountRepository = Awaited<ReturnType<typeof openAccountRepository>>
type Target = NonNullable<AuditEvent['target']>

/** The approved age of the second factor at a command. */
export const proofLifetimeMs = 10 * 60_000

export interface Command {
  readonly operationId: string
  readonly reason: string
}
/** Exactly these fields. The reason stays in the audit log, so it is short and plain text. */
function command<Extra extends string = never>(body: unknown, ...extra: Extra[]) {
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}, names = ['operationId', 'reason', ...extra]
  const { operationId, reason } = given
  if (Object.keys(given).length !== names.length || names.some(name => typeof given[name] !== 'string') || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(operationId as string) ||
      reason !== (reason as string).trim() || !/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{5,300}$/u.test(reason as string)) throw new BadRequestException(adminFailure)
  return given as Record<'operationId' | 'reason' | Extra, string>
}

/** Runs commands of staff. The change and its audit event are one transaction, and the event keeps the outcome for a repeated request. */
export function staffCommands(accounts: AccountRepository, admin: AdminRepository, clock: Clock = utcClock) {
  const { staff: members, sessions, audit: events } = admin.models
  const audit = adminAudit(admin, clock), access = accountAccess(accounts.models, clock)

  /** `apply` tells whether the record was in the state that the command needs. If not, nothing has changed, and the outcome is `failed`. */
  async function run(staff: StaffSession, { operationId, reason }: Command, action: string, target: Target, requestId: string, apply: (session: ClientSession) => Promise<AuditOutcome | boolean>) {
    if (+clock.now() - +staff.verifiedAt > proofLifetimeMs) throw new HttpException(adminFailure, 428)
    async function earlier() {
      const event = await events.findOne({ operationId }).lean()
      if (!event) return null
      if (event.staffId !== staff.staffId || event.action !== action || event.targetKind !== target.kind || event.targetId !== target.id) throw new ConflictException(adminFailure)
      return { outcome: event.outcome, at: event.at }
    }
    const known = await earlier()
    if (known) return known
    try {
      return await accounts.transaction(async session => {
        // The member may have lost the role or the session since the guard asked. Raising the revision makes this wait for, or lose against, any such change,
        // so two Super Admins cannot take the role from each other at the same time.
        const actor = await members.updateOne({ _id: staff.staffId, status: 'active', role: staff.role as StaffRole }, { $inc: { revision: 1 } }, { session })
        if (!actor.matchedCount || !await sessions.exists({ _id: staff.sessionId, stage: 'active' }).session(session)) throw new ForbiddenException(adminFailure)
        const result = await apply(session), outcome = typeof result === 'string' ? result : result ? 'succeeded' : 'failed'
        return { outcome, at: await audit.record({ action, outcome, staffId: staff.staffId, target, requestId, reason, operationId }, session) }
      })
    } catch (error) {
      // The same request, sent twice at once. The other one was first.
      const first = (error as { code?: unknown }).code === 11000 && await earlier()
      if (first) return first
      throw error
    }
  }

  const account = (id: string): Target => ({ kind: 'account', id })
  /** Nobody changes their own access. The member who acts is an active Super Admin and stays one, so there is always one left. */
  const onStaff = (staff: StaffSession, input: Command, action: string, id: string, requestId: string, filter: Record<string, unknown>, change: object) =>
    run(staff, input, action, { kind: 'staff', id }, requestId, async session => id === staff.staffId ? 'denied' : !!await changeStaff(admin, { ...filter, _id: id }, { $set: change }, session))
  return {
    suspend: (staff: StaffSession, id: string, input: Command, requestId: string) => run(staff, input, 'accounts.suspend', account(id), requestId, session => access.suspend(id, session)),
    reactivate: (staff: StaffSession, id: string, input: Command, requestId: string) => run(staff, input, 'accounts.reactivate', account(id), requestId, session => access.reactivate(id, session)),
    revokeAll: (staff: StaffSession, id: string, input: Command, requestId: string) => run(staff, input, 'sessions.revoke-all', account(id), requestId, session => access.revokeAll(id, session)),
    revoke: (staff: StaffSession, id: string, sessionId: string, input: Command, requestId: string) =>
      run(staff, input, 'sessions.revoke', { kind: 'session', id: sessionId }, requestId, session => access.revoke(id, sessionId, session)),
    setRole: (staff: StaffSession, id: string, role: string, input: Command, requestId: string) => onStaff(staff, input, 'staff.role.' + role, id, requestId, { role: { $ne: role } }, { role }),
    disable: (staff: StaffSession, id: string, input: Command, requestId: string) => onStaff(staff, input, 'staff.disable', id, requestId, { status: 'active' }, { status: 'disabled' }),
    enable: (staff: StaffSession, id: string, input: Command, requestId: string) => onStaff(staff, input, 'staff.enable', id, requestId, { status: 'disabled' }, { status: 'active' }),
    async members(query: unknown) {
      const { items, nextCursor } = await readPage(admin.records, 'admin_staff', listQuery(query, 'staff', { filters: [], sorts: { name: { field: 'name', direction: 1, unique: true } } }), {},
        ['role', 'status', 'createdAt', 'passwordHash'])
      return { items: items.map(({ _id, name, role, status, createdAt, passwordHash }) => ({ id: _id, name, role, status, createdAt: time(createdAt), enrolled: !!passwordHash })), nextCursor }
    },
  }
}
export type StaffCommands = ReturnType<typeof staffCommands>
export const STAFF_COMMANDS = Symbol('Staff commands')

/** Exists only when the commands are on. Each route is one command. */
@Controller('admin/accounts/:id')
export class AdminAccountCommandsController {
  constructor(@Inject(STAFF_COMMANDS) private readonly commands: StaffCommands) {}

  @Post('suspend') @HttpCode(200) @Admin('accounts.suspend')
  suspend(@Param('id') id: string, @Body() body: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.commands.suspend(staff, recordId(id), command(body), requestIdOf(response)))
  }

  @Post('reactivate') @HttpCode(200) @Admin('accounts.reactivate')
  reactivate(@Param('id') id: string, @Body() body: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.commands.reactivate(staff, recordId(id), command(body), requestIdOf(response)))
  }

  @Post('sessions/revoke') @HttpCode(200) @Admin('sessions.revoke')
  revokeAll(@Param('id') id: string, @Body() body: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.commands.revokeAll(staff, recordId(id), command(body), requestIdOf(response)))
  }

  @Post('sessions/:session/revoke') @HttpCode(200) @Admin('sessions.revoke')
  revoke(@Param('id') id: string, @Param('session') sessionId: string, @Body() body: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.commands.revoke(staff, recordId(id), recordId(sessionId), command(body), requestIdOf(response)))
  }
}

/** Exists only when the commands are on. New members and resets stay with the command in the container. */
@Controller('admin/staff')
export class AdminStaffController {
  constructor(@Inject(STAFF_COMMANDS) private readonly commands: StaffCommands) {}

  @Get() @Admin('staff.manage')
  list(@Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.commands.members(query))
  }

  @Post(':id/role') @HttpCode(200) @Admin('staff.manage')
  role(@Param('id') id: string, @Body() body: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    const { role, ...input } = command(body, 'role')
    if (!staffRoles.some(known => known === role)) throw new BadRequestException(adminFailure)
    return available(response, () => this.commands.setRole(staff, recordId(id), role, input, requestIdOf(response)))
  }

  @Post(':id/disable') @HttpCode(200) @Admin('staff.manage')
  disable(@Param('id') id: string, @Body() body: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.commands.disable(staff, recordId(id), command(body), requestIdOf(response)))
  }

  @Post(':id/enable') @HttpCode(200) @Admin('staff.manage')
  enable(@Param('id') id: string, @Body() body: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.commands.enable(staff, recordId(id), command(body), requestIdOf(response)))
  }
}
