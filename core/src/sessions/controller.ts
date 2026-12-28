import {
  Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject, Optional,
  Param, Post, Req, Res, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common'
import type { RecoverySink } from '../account-lifecycle/service'
import { genericAuthFailure } from '../auth/abuse'
import { accessLifetime, refreshLifetime, sessionIdFormat, type accountSessions } from './service'

export const RECOVERY_SINK = Symbol('Account recovery ingress')
export const ACCOUNT_SESSIONS = Symbol('Account sessions')
export const SESSION_ORIGINS = Symbol('Session origins')
export const accessCookie = '__Host-salimon-access'
const refreshCookie = '__Host-salimon-refresh'
type Sessions = Awaited<ReturnType<typeof accountSessions>>
export type Request = { headers: Record<string, string | string[] | undefined>; ip: string }
export type Response = { setHeader(name: string, value: string | string[]): void; status(code: number): unknown; once(event: 'finish', listener: () => void): void }

export function header(request: Request, name: string) {
  const value = request.headers[name]
  return typeof value === 'string' ? value : ''
}

export function cookie(request: Request, name: string) {
  const values = header(request, 'cookie').split(';').map(field => field.trim())
    .filter(field => field.startsWith(name + '='))
  return values.length === 1 ? values[0]!.slice(name.length + 1) : ''
}

export function writeCookies(response: Response, access = '', refresh = '', others: readonly string[] = []) {
  const directive = 'Path=/; HttpOnly; Secure; SameSite=Strict'
  response.setHeader('Set-Cookie', [
    `${accessCookie}=${access}; ${directive}; Max-Age=${access ? accessLifetime / 1000 : 0}`,
    `${refreshCookie}=${refresh}; ${directive}; Max-Age=${refresh ? refreshLifetime / 1000 : 0}`,
    ...others,
  ])
}

@Controller('auth')
export class SessionController {
  constructor(
    @Inject(ACCOUNT_SESSIONS) private readonly sessions: Sessions,
    @Inject(SESSION_ORIGINS) private readonly origins: readonly string[],
    @Optional() @Inject(RECOVERY_SINK) private readonly offerRecovery?: RecoverySink,
  ) {}

  private origin(request: Request, mutation: boolean) {
    const value = request.headers.origin
    if (!mutation && value === undefined) return
    if (typeof value !== 'string' || !this.origins.includes(value)) throw new ForbiddenException(genericAuthFailure)
  }

  private async run<T>(action: () => Promise<T>) {
    try { return await action() } catch (cause) { throw new ServiceUnavailableException(genericAuthFailure, { cause }) }
  }

  private async current(request: Request, mutation = false) {
    this.origin(request, mutation)
    const current = await this.run(() => this.sessions.context(cookie(request, accessCookie)))
    if (!current) throw new UnauthorizedException(genericAuthFailure)
    if (mutation && !this.sessions.validCsrf(current.sessionId, header(request, 'x-csrf-token'))) {
      throw new ForbiddenException(genericAuthFailure)
    }
    return current
  }

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.origin(req, true)
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UnauthorizedException(genericAuthFailure)
    const { identifier, password, captcha } = body as Record<string, unknown>
    if (Object.keys(body).some(key => !['identifier', 'password', 'captcha'].includes(key)) ||
        typeof identifier !== 'string' || !identifier.length || identifier.length > 254 ||
        typeof password !== 'string' || (captcha !== undefined && typeof captcha !== 'string')) {
      throw new UnauthorizedException(genericAuthFailure)
    }
    const result = await this.run(() => this.sessions.login(identifier, password, captcha ?? '', req.ip))
    if (!result) {
      await this.offerRecovery?.({ identifier, ip: req.ip })
      throw new UnauthorizedException(genericAuthFailure)
    }
    writeCookies(res, result.access, result.refresh)
    return { csrf: result.csrf }
  }

  @Get('csrf')
  @Header('Cache-Control', 'no-store')
  async csrf(@Req() req: Request) {
    this.origin(req, false)
    const csrf = await this.run(() => this.sessions.csrf(cookie(req, refreshCookie), req.ip))
    if (!csrf) throw new UnauthorizedException(genericAuthFailure)
    return { csrf }
  }

  @Post('refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.origin(req, true)
    const csrf = header(req, 'x-csrf-token')
    if (!csrf) throw new ForbiddenException(genericAuthFailure)
    const result = await this.run(() => this.sessions.refresh(
      cookie(req, refreshCookie), header(req, 'x-refresh-request'), csrf, req.ip,
    ))
    if (result.kind === 'conflict') throw new ConflictException(genericAuthFailure)
    if (result.kind !== 'rotated') throw new UnauthorizedException(genericAuthFailure)
    writeCookies(res, result.access, result.refresh)
    return { csrf: result.csrf }
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  async me(@Req() req: Request) {
    const current = await this.current(req)
    return current
  }

  @Get('sessions')
  @Header('Cache-Control', 'no-store')
  async list(@Req() req: Request) {
    const current = await this.current(req)
    return this.run(() => this.sessions.list(current.accountId, current.sessionId))
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revoke(@Param('id') id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const current = await this.current(req, true)
    if (sessionIdFormat.test(id)) await this.run(() => this.sessions.revoke(current.accountId, id))
    if (id === current.sessionId) writeCookies(res)
  }

  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const current = await this.current(req, true)
    await this.run(() => this.sessions.revoke(current.accountId, current.sessionId))
    writeCookies(res)
  }

  @Post('logout-all')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async logoutAll(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const current = await this.current(req, true)
    await this.run(() => this.sessions.revokeAll(current.accountId))
    writeCookies(res)
  }
}
