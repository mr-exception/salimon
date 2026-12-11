import { createHash } from 'node:crypto'
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Inject, Post, Req,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common'
import { genericAuthAccepted, genericAuthFailure } from '../auth/abuse'
import { ACCOUNT_SESSIONS, SESSION_ORIGINS, accessCookie, cookie, header, type Request } from '../sessions/controller'
import type { accountSessions } from '../sessions/service'
import type { accountEmailChanges } from './service'

export const ACCOUNT_EMAIL_CHANGES = Symbol('Account email changes')
export const EMAIL_CHANGE_API_ORIGIN = Symbol('Email change API origin')

const confirmationScript = `
const token = new URLSearchParams(location.hash.slice(1)).get('token');
history.replaceState(null, '', location.pathname);
const button = document.querySelector('button');
const result = document.querySelector('[role=status]');
button.disabled = !token;
if (!token) result.textContent = 'This confirmation link is incomplete.';
button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    const context = await fetch('./me');
    if (!context.ok) {
      result.textContent = 'Open this link in the session that requested the change.';
      button.disabled = false;
      return;
    }
    const { csrf } = await context.json();
    const response = await fetch(location.pathname, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
      body: JSON.stringify({ token }),
    });
    result.textContent = response.ok ? 'Your email address was updated.' : 'This email change could not be completed.';
    button.disabled = response.ok;
  } catch {
    result.textContent = 'The service is temporarily unavailable. Try again.';
    button.disabled = false;
  }
});`
const scriptHash = createHash('sha256').update(confirmationScript).digest('base64')

function field(body: unknown, name: string, max: number) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1) {
    throw new BadRequestException(genericAuthFailure)
  }
  const value = (body as Record<string, unknown>)[name]
  if (typeof value !== 'string' || !value.length || value.length > max) throw new BadRequestException(genericAuthFailure)
  return value
}

@Controller('auth')
export class EmailChangeController {
  constructor(
    @Inject(ACCOUNT_EMAIL_CHANGES) private readonly changes: ReturnType<typeof accountEmailChanges>,
    @Inject(ACCOUNT_SESSIONS) private readonly sessions: Awaited<ReturnType<typeof accountSessions>>,
    @Inject(SESSION_ORIGINS) private readonly origins: readonly string[],
    @Inject(EMAIL_CHANGE_API_ORIGIN) private readonly apiOrigin: string,
  ) {}

  private async current(req: Request, allowApi = false) {
    const origin = header(req, 'origin')
    if (!this.origins.includes(origin) && !(allowApi && origin === this.apiOrigin)) {
      throw new ForbiddenException(genericAuthFailure)
    }
    const current = await this.sessions.context(cookie(req, accessCookie)).catch(() => {
      throw new ServiceUnavailableException(genericAuthFailure)
    })
    if (!current) throw new UnauthorizedException(genericAuthFailure)
    if (!this.sessions.validCsrf(current.sessionId, header(req, 'x-csrf-token'))) {
      throw new ForbiddenException(genericAuthFailure)
    }
    return current
  }

  @Post('request-email-change')
  @Header('Cache-Control', 'no-store')
  @HttpCode(202)
  async request(@Body() body: unknown, @Req() req: Request) {
    const current = await this.current(req)
    const email = field(body, 'email', 254)
    await this.changes.request(current, email, req.ip).catch(() => {
      process.stderr.write(JSON.stringify({ level: 'warn', event: 'core.email_change_request_failed' }) + '\n')
    })
    return { message: genericAuthAccepted }
  }

  @Get('confirm-email-change')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`)
  page() {
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Confirm your Salimon email change</title><main><h1>Confirm your Salimon email change</h1>
<button type="button" disabled>Confirm email change</button><p role="status"></p>
<noscript>JavaScript is required to confirm this link.</noscript></main><script>${confirmationScript}</script></html>`
  }

  @Post('confirm-email-change')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  async confirm(@Body() body: unknown, @Req() req: Request) {
    const current = await this.current(req, true)
    const token = field(body, 'token', 43)
    const confirmed = await this.changes.confirm(current, token, req.ip).catch(() => {
      throw new ServiceUnavailableException(genericAuthFailure)
    })
    if (!confirmed) throw new BadRequestException(genericAuthFailure)
  }
}
