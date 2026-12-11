import { createHash } from 'node:crypto'
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Inject, Optional, Post,
  Req, Res, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common'
import { genericAuthAccepted, genericAuthFailure } from '../auth/abuse'
import { PasswordPolicyError } from '../auth/password'
import type { RecoverySink } from '../account-lifecycle/service'
import { ACCOUNT_SESSIONS, RECOVERY_SINK, accessCookie, cookie, header, SESSION_ORIGINS, writeCookies,
  type Request, type Response } from '../sessions/controller'
import type { accountSessions } from '../sessions/service'
import { logResetRequestFailure, type accountPasswords } from './service'

export const ACCOUNT_PASSWORDS = Symbol('Account passwords')
export const PASSWORD_API_ORIGIN = Symbol('Password API origin')
const resetScript = `
const token = new URLSearchParams(location.hash.slice(1)).get('token');
history.replaceState(null, '', location.pathname);
const form = document.querySelector('form');
const button = document.querySelector('button');
const result = document.querySelector('[role=status]');
button.disabled = !token;
if (!token) result.textContent = 'This recovery link is incomplete.';
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!token || button.disabled) return;
  button.disabled = true;
  try {
    const password = new FormData(form).get('password');
    const response = await fetch(location.pathname, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password }),
    });
    form.reset();
    result.textContent = response.ok ? 'Password updated. Sign in again.' : 'Password reset could not be completed.';
    button.disabled = response.ok;
  } catch {
    result.textContent = 'The service is temporarily unavailable. Try again.';
    button.disabled = false;
  }
});`
const scriptHash = createHash('sha256').update(resetScript).digest('base64')

function fields<K extends string>(body: unknown, keys: readonly K[]): Record<K, string> {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== keys.length) {
    throw new BadRequestException(genericAuthFailure)
  }
  const values = body as Record<string, unknown>
  for (const key of keys) {
    const value = values[key]
    if (typeof value !== 'string' || value.length < 1 || value.length > 256) {
      throw new BadRequestException(genericAuthFailure)
    }
  }
  return values as Record<K, string>
}

@Controller('auth')
export class PasswordController {
  constructor(
    @Inject(ACCOUNT_PASSWORDS) private readonly passwords: ReturnType<typeof accountPasswords>,
    @Inject(ACCOUNT_SESSIONS) private readonly sessions: Awaited<ReturnType<typeof accountSessions>>,
    @Inject(SESSION_ORIGINS) private readonly origins: readonly string[],
    @Inject(PASSWORD_API_ORIGIN) private readonly apiOrigin: string,
    @Optional() @Inject(RECOVERY_SINK) private readonly offerRecovery?: RecoverySink,
  ) {}

  private origin(req: Request, allowApi = false) {
    const value = header(req, 'origin')
    if (!this.origins.includes(value) && !(allowApi && value === this.apiOrigin)) {
      throw new ForbiddenException(genericAuthFailure)
    }
  }

  private async run<T>(action: () => Promise<T>) {
    try { return await action() } catch (error) {
      if (error instanceof PasswordPolicyError) throw new BadRequestException(genericAuthFailure)
      throw new ServiceUnavailableException(genericAuthFailure)
    }
  }

  private async current(req: Request) {
    this.origin(req)
    const current = await this.run(() => this.sessions.context(cookie(req, accessCookie)))
    if (!current) throw new UnauthorizedException(genericAuthFailure)
    if (!this.sessions.validCsrf(current.sessionId, header(req, 'x-csrf-token'))) {
      throw new ForbiddenException(genericAuthFailure)
    }
    return current
  }

  @Post('set-password')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  async set(@Body() body: unknown, @Req() req: Request) {
    const current = await this.current(req)
    const { password } = fields(body, ['password'])
    if (!await this.run(() => this.passwords.update(current, password, undefined, req.ip))) {
      throw new BadRequestException(genericAuthFailure)
    }
  }

  @Post('change-password')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  async change(@Body() body: unknown, @Req() req: Request) {
    const current = await this.current(req)
    const { oldPassword, password } = fields(body, ['oldPassword', 'password'])
    if (!await this.run(() => this.passwords.update(current, password, oldPassword, req.ip))) {
      throw new BadRequestException(genericAuthFailure)
    }
  }

  @Post('forgot-password')
  @Header('Cache-Control', 'no-store')
  @HttpCode(202)
  async forgot(@Body() body: unknown, @Req() req: Request,
    @Res({ passthrough: true }) res: { once(event: 'finish', listener: () => void): void }) {
    this.origin(req, true)
    const { email } = fields(body, ['email'])
    const address = await this.passwords.admitReset(email, req.ip).catch(logResetRequestFailure)
    // The response depends only on anonymous admission, never account work.
    if (address) res.once('finish', () => {
      this.passwords.enqueueReset(address)
      this.offerRecovery?.({ identifier: address, ip: req.ip })
    })
    return { message: genericAuthAccepted }
  }

  @Get('reset-password')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`)
  page() {
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Reset your Salimon password</title><main><h1>Reset your Salimon password</h1><form>
<label>New password <input type="password" name="password" autocomplete="new-password" required></label>
<button disabled>Reset password</button></form><p role="status"></p>
<noscript>JavaScript is required to reset your password.</noscript></main><script>${resetScript}</script></html>`
  }

  @Post('reset-password')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  async reset(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.origin(req, true)
    const { token, password } = fields(body, ['token', 'password'])
    if (!await this.run(() => this.passwords.reset(token, password, req.ip))) {
      throw new BadRequestException(genericAuthFailure)
    }
    writeCookies(res)
  }
}
