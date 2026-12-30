import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UnauthorizedException } from '@nestjs/common'
import type { ServerResponse } from 'node:http'
import { PasswordPolicyError } from '../auth/password'
import { cookie, header } from '../sessions/controller'
import { Admin, adminCookie, adminFailure, available, requestIdOf, Staff, tooMany, type AdminRequest } from './access'
import { staffSessionLimits, type StaffSession, type StaffSessions } from './sessions'

export const STAFF_SESSIONS = Symbol('Staff sessions')
type Response = Pick<ServerResponse, 'setHeader' | 'getHeader'>

/** Exactly these text fields. Lengths are bounded here, because hashing and counting depend on them. */
export function texts<Name extends string>(body: unknown, ...names: Name[]) {
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  if (Object.keys(given).length !== names.length || names.some(name => typeof given[name] !== 'string' || (given[name] as string).length > 256)) {
    throw new BadRequestException(adminFailure)
  }
  return given as Record<Name, string>
}

function writeCookie(response: Response, token = '') {
  response.setHeader('Set-Cookie', `${adminCookie}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${token ? staffSessionLimits.totalMs / 1000 : 0}`)
}

@Controller('admin/auth')
export class StaffAuthController {
  constructor(@Inject(STAFF_SESSIONS) private readonly sessions: StaffSessions) {}

  /** One refusal for every wrong proof. Which part was wrong is nobody's business. */
  private async step<T extends { kind: string }>(request: AdminRequest, response: Response, action: (caller: { ip: string; requestId: string }) => Promise<T>) {
    const outcome = await available(response, () => action({ ip: request.ip, requestId: requestIdOf(response) }).catch((error: unknown) => {
      if (error instanceof PasswordPolicyError) throw new BadRequestException(error.message)
      throw error
    }))
    if (outcome.kind === 'denied') throw new UnauthorizedException(adminFailure)
    if (outcome.kind === 'limited') throw tooMany(response, (outcome as unknown as { retryAfterMs: number }).retryAfterMs)
    const { kind: _, token, ...answer } = outcome as unknown as { kind: string; token: string }
    writeCookie(response, token)
    return answer
  }

  @Post('login') @HttpCode(200) @Admin('sign-in-step')
  login(@Body() body: unknown, @Req() request: AdminRequest, @Res({ passthrough: true }) response: Response) {
    const input = texts(body, 'name', 'password')
    return this.step(request, response, caller => this.sessions.login(input, caller, cookie(request, adminCookie)))
  }

  @Post('mfa') @HttpCode(200) @Admin('sign-in-step')
  mfa(@Body() body: unknown, @Req() request: AdminRequest, @Res({ passthrough: true }) response: Response) {
    const input = body && typeof body === 'object' && 'recoveryCode' in body ? texts(body, 'recoveryCode') : texts(body, 'code')
    return this.step(request, response, caller => this.sessions.verify(cookie(request, adminCookie), header(request, 'x-csrf-token'), input, caller))
  }

  @Post('enroll') @HttpCode(200) @Admin('sign-in-step')
  enroll(@Body() body: unknown, @Req() request: AdminRequest, @Res({ passthrough: true }) response: Response) {
    const input = texts(body, 'code', 'password')
    return this.step(request, response, caller => this.sessions.enroll(input, caller))
  }

  @Post('enroll/confirm') @HttpCode(200) @Admin('sign-in-step')
  confirm(@Body() body: unknown, @Req() request: AdminRequest, @Res({ passthrough: true }) response: Response) {
    const { code } = texts(body, 'code')
    return this.step(request, response, caller => this.sessions.confirmEnrollment(cookie(request, adminCookie), header(request, 'x-csrf-token'), code, caller))
  }

  /** Refused with 400 and not 401, because the session itself is still good. */
  @Post('prove') @HttpCode(200) @Admin('signed-in')
  async prove(@Body() body: unknown, @Staff() staff: StaffSession, @Req() request: AdminRequest, @Res({ passthrough: true }) response: Response) {
    const { code } = texts(body, 'code')
    const outcome = await available(response, () => this.sessions.prove(staff, code, { ip: request.ip, requestId: requestIdOf(response) }))
    if (outcome.kind === 'limited') throw tooMany(response, outcome.retryAfterMs)
    if (outcome.kind === 'denied') throw new BadRequestException(adminFailure)
    return {}
  }

  @Get('me') @Admin('signed-in')
  me(@Staff() { name, role, permissions, recoveryCodesLeft, endsAt, sessionId }: StaffSession) {
    return { name, role, permissions, recoveryCodesLeft, endsAt, csrf: this.sessions.csrfFor(sessionId) }
  }

  @Post('logout') @HttpCode(204) @Admin('signed-in')
  async logout(@Staff() staff: StaffSession, @Req() request: AdminRequest, @Res({ passthrough: true }) response: Response) {
    await available(response, () => this.sessions.logout(staff, { ip: request.ip, requestId: requestIdOf(response) }))
    writeCookie(response)
  }
}
