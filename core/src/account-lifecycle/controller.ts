import { createHash } from 'node:crypto'
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Inject, Post, Req, Res,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common'
import { genericAuthAccepted, genericAuthFailure } from '../auth/abuse'
import { PasswordPolicyError } from '../auth/password'
import { ACCOUNT_SESSIONS, SESSION_ORIGINS, accessCookie, cookie, header, writeCookies,
  type Request, type Response } from '../sessions/controller'
import type { accountSessions } from '../sessions/service'
import type { accountLifecycle } from './service'

export const ACCOUNT_LIFECYCLE = Symbol('Local account lifecycle')
export const LIFECYCLE_API_ORIGIN = Symbol('Account lifecycle API origin')

const script = `
const token = new URLSearchParams(location.hash.slice(1)).get('token');
history.replaceState(null, '', location.pathname);
const form = document.querySelector('form');
const button = document.querySelector('button');
const status = document.querySelector('[role=status]');
button.disabled = !token;
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!token || button.disabled) return;
  button.disabled = true;
  try {
    const fields = new FormData(form);
    const response = await fetch(location.pathname, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, proof: fields.get('proof'), password: fields.get('password') }),
    });
    status.textContent = response.ok ? 'Account reactivated. Sign in again.' : 'Account recovery could not be completed.';
    if (response.ok) form.reset();
    button.disabled = response.ok;
  } catch {
    status.textContent = 'The service is temporarily unavailable. Try again.';
    button.disabled = false;
  }
});`
const scriptHash = createHash('sha256').update(script).digest('base64')

function fields(body: unknown, allowed: string[]) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k))) {
    throw new BadRequestException(genericAuthFailure)
  }
  return body as Record<string, unknown>
}

@Controller('auth')
export class AccountLifecycleController {
  constructor(
    @Inject(ACCOUNT_LIFECYCLE) private readonly lifecycle: ReturnType<typeof accountLifecycle>,
    @Inject(ACCOUNT_SESSIONS) private readonly sessions: Awaited<ReturnType<typeof accountSessions>>,
    @Inject(SESSION_ORIGINS) private readonly origins: readonly string[],
    @Inject(LIFECYCLE_API_ORIGIN) private readonly apiOrigin: string,
  ) {}

  private origin(req: Request, self = false) {
    const origin = header(req, 'origin')
    if (!this.origins.includes(origin) && !(self && origin === this.apiOrigin)) throw new ForbiddenException(genericAuthFailure)
  }

  private async run<T>(operation: () => Promise<T>) {
    try { return await operation() } catch (error) {
      if (error instanceof PasswordPolicyError) throw new BadRequestException(genericAuthFailure)
      throw new ServiceUnavailableException(genericAuthFailure)
    }
  }

  @Post('delete-account')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async remove(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.origin(req)
    if (fields(body, ['confirm']).confirm !== true) throw new BadRequestException(genericAuthFailure)
    const context = await this.run(() => this.sessions.context(cookie(req, accessCookie)))
    if (!context) throw new UnauthorizedException(genericAuthFailure)
    if (!this.sessions.validCsrf(context.sessionId, header(req, 'x-csrf-token'))) throw new ForbiddenException(genericAuthFailure)
    const result = await this.run(() => this.lifecycle.remove(context, req.ip))
    if (!result) throw new BadRequestException(genericAuthFailure)
    writeCookies(res)
    return result
  }

  @Post('request-reactivation')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  request(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.origin(req, true)
    const { identifier } = fields(body, ['identifier'])
    if (typeof identifier !== 'string' || !identifier.length || identifier.length > 254) throw new BadRequestException(genericAuthFailure)
    res.once('finish', () => this.lifecycle.offerRecovery({ identifier, ip: req.ip }))
    return { message: genericAuthAccepted }
  }

  @Get('reactivate-account')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`)
  page() {
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Reactivate your Salimon account</title><main><h1>Reactivate your Salimon account</h1>
<p>If your email was unverified when you deleted the account, enter your saved recovery proof and set a new password.</p>
<form><label>Recovery proof <input name="proof" autocomplete="off"></label>
<label>New password <input name="password" type="password" autocomplete="new-password"></label>
<button disabled>Reactivate account</button></form><p role="status"></p></main><script>${script}</script></html>`
  }

  @Post('reactivate-account')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async reactivate(@Body() body: unknown, @Req() req: Request) {
    this.origin(req, true)
    const { token, proof = '', password = '' } = fields(body, ['token', 'proof', 'password'])
    if (typeof token !== 'string' || token.length !== 43 || typeof proof !== 'string' || proof.length > 43 ||
        typeof password !== 'string' || password.length > 256) throw new BadRequestException(genericAuthFailure)
    if (!await this.run(() => this.lifecycle.reactivate(token, proof, password, req.ip))) {
      throw new BadRequestException(genericAuthFailure)
    }
  }
}
