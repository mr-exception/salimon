import { randomUUID } from 'node:crypto'
import { createParamDecorator, ForbiddenException, HttpException, ServiceUnavailableException, SetMetadata, UnauthorizedException,
  type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { ServerResponse } from 'node:http'
import { windowedCounter } from '../admission'
import { requestIdHeader } from '../request-diagnostics'
import { cookie, header, type Request } from '../sessions/controller'
import type { AdminAudit } from './audit'
import type { Permission } from './permissions'
import type { StaffSession, StaffSessions } from './sessions'

export const adminCookie = '__Host-salimon-admin'
export const adminFailure = 'Unable to complete the request.'
const access = 'salimon:admin-access'

/** Who may use a route: a permission, any signed-in staff, or a step of the sign-in, which checks its own proof. */
export type AdminAccess = Permission | 'signed-in' | 'sign-in-step'
/** Every admin route needs this. Without it nobody gets in. */
export const Admin = (rule: AdminAccess) => SetMetadata(access, rule)

/** Also with other letters, because Express ignores their case. */
export const isAdminPath = (path: string) => /^\/api\/v1\/admin(?:\/|$)/i.test(path)

export type AdminRequest = Request & { method: string; route?: { path?: unknown }; staff?: StaffSession }
type AdminResponse = Pick<ServerResponse, 'setHeader' | 'getHeader'>

/** The signed-in member that the guard admitted. */
export const Staff = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { staff } = context.switchToHttp().getRequest<AdminRequest>()
  if (!staff) throw new ForbiddenException(adminFailure)
  return staff
})

/** Marks an answer before anything can refuse the request, so that every answer has its ID and none is kept. */
export function adminAnswers(_: unknown, response: AdminResponse, next: () => void) {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader(requestIdHeader, randomUUID())
  next()
}
export const requestIdOf = (response: AdminResponse) => String(response.getHeader(requestIdHeader))

export function tooMany(response: AdminResponse, retryAfterMs: number) {
  response.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))))
  return new HttpException(adminFailure, 429)
}

/** A failure of a source. The log has the reason, and the answer only says when to come back. */
export async function available<T>(response: AdminResponse, action: () => Promise<T>) {
  try { return await action() } catch (cause) {
    if (cause instanceof HttpException) throw cause
    response.setHeader('Retry-After', '5')
    throw new ServiceUnavailableException(adminFailure, { cause })
  }
}

/** Stands before every route of Core and decides about those of the administration. */
export class AdminGuard implements CanActivate {
  private readonly requests = windowedCounter(240, 60_000)
  constructor(private readonly sessions: StaffSessions, private readonly audit: AdminAudit, private readonly origin: string) {}

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp(), request = http.getRequest<AdminRequest>(), response = http.getResponse<AdminResponse>()
    // The registered template, which no spelling of an address can change.
    if (!isAdminPath(String(request.route?.path ?? ''))) return true
    const rule = Reflect.getMetadata(access, context.getHandler()) as AdminAccess | undefined
    if (!rule) throw new ForbiddenException(adminFailure)
    const reads = request.method === 'GET'
    if (request.headers.origin === undefined ? !reads : request.headers.origin !== this.origin) throw new ForbiddenException(adminFailure)
    if (rule === 'sign-in-step') return true

    const staff = await available(response, () => this.sessions.authenticate(cookie(request, adminCookie), reads && header(request, 'x-background') === '1'))
    if (!staff) throw new UnauthorizedException(adminFailure)
    const waitMs = this.requests.take(staff.sessionId)
    if (waitMs) throw tooMany(response, waitMs)
    if (!reads && !this.sessions.validCsrf(staff.sessionId, header(request, 'x-csrf-token'))) throw new ForbiddenException(adminFailure)
    if (rule !== 'signed-in' && !staff.permissions.includes(rule)) {
      await available(response, () => this.audit.record({ action: rule, outcome: 'denied', staffId: staff.staffId, requestId: requestIdOf(response) }))
      throw new ForbiddenException(adminFailure)
    }
    request.staff = staff
    return true
  }
}
