import { createHash } from 'node:crypto'
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Inject, Optional, Post, Req, ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common'
import { genericAuthAccepted, genericAuthFailure } from '../auth/abuse'
import { PasswordPolicyError } from '../auth/password'
import { InvalidRegistration, type manualRegistration } from './service'

import type { RecoverySink } from '../account-lifecycle/service'
import { ACCOUNT_SESSIONS, RECOVERY_SINK, SESSION_ORIGINS, accessCookie, cookie, header, type Request } from '../sessions/controller'
import type { accountSessions } from '../sessions/service'

export const REGISTRATION = Symbol('Local registration')
export const REGISTRATION_ORIGINS = Symbol('Registration origins')
type Registration = Awaited<ReturnType<typeof manualRegistration>>

function fields<K extends string>(body: unknown, names: readonly K[]): Record<K, string> {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== names.length) {
    throw new BadRequestException(genericAuthFailure)
  }
  const values = body as Record<string, unknown>
  for (const name of names) {
    const value = values[name]
    if (typeof value !== 'string' || !value.length) throw new BadRequestException(genericAuthFailure)
  }
  return values as Record<K, string>
}

/** A page of Core with one button. The link carries its token in the fragment, which leaves the address before anything else happens. */
function linkPage({ title, text, button, missing, script }: { title: string; text: string; button: string; missing: string; script: string }) {
  const code = `
const token = new URLSearchParams(location.hash.slice(1)).get('token');
history.replaceState(null, '', location.pathname);
const button = document.querySelector('button');
const result = document.querySelector('[role=status]');
const send = (body, headers) => fetch(location.pathname, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ token, ...body }),
});
button.disabled = !token;
if (!token) result.textContent = '${missing}';
button.addEventListener('click', async () => {
  button.disabled = true;
  try {${script}
  } catch {
    result.textContent = 'The service is temporarily unavailable. Try again.';
    button.disabled = false;
  }
});`
  const hash = createHash('sha256').update(code).digest('base64')
  return {
    policy: `default-src 'none'; script-src 'sha256-${hash}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    html: `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title><main><h1>${title}</h1>${text}
<button type="button" disabled>${button}</button><p role="status"></p>
<noscript>JavaScript is required to use this link.</noscript></main><script>${code}</script></html>`,
  }
}

const verification = linkPage({
  title: 'Verify your Salimon email', button: 'Verify email', missing: 'This verification link is incomplete.',
  text: `<p>Sign in to your account in this browser first. <a href="CLIENT" target="_blank" rel="noopener">Open Salimon to sign in</a>, then come back to this page.</p>`,
  script: `
    const account = await fetch('./me');
    if (!account.ok) {
      result.textContent = account.status === 401 ? 'You are not signed in to Salimon in this browser. Sign in, then try again.' :
        'The service is temporarily unavailable. Try again.';
      button.disabled = false;
      return;
    }
    const { csrf } = await account.json();
    const response = await send({}, { 'x-csrf-token': csrf });
    result.textContent = response.ok ? 'Your Salimon email has been verified.' : response.status >= 500 || response.status === 429 ?
      'The service is temporarily unavailable. Try again.' :
      'This verification could not be completed. Check that you are signed in to the account that the email is for, or ask for a new email.';
    button.disabled = response.ok;`,
})
const reclaim = linkPage({
  title: 'Free your email address', button: 'End that account and free my address', missing: 'This link is incomplete.',
  text: `<p>An account that was never verified holds your email address. If that account is yours, close this page, sign in to it and verify your email instead.</p>
<p>Otherwise you can end that account here. Its username, sign-ins and game are gone for good, and nobody can take them over. Then you can create your own account.</p>`,
  script: `
    const response = await send({ confirm: true });
    result.textContent = response.ok ? 'Your address is free. You can create a new account with it now.' : response.status >= 500 || response.status === 429 ?
      'The service is temporarily unavailable. Try again.' : 'This could not be completed. The link may have expired.';
    button.disabled = response.ok || response.status === 400;`,
})

@Controller('auth')
export class RegistrationController {
  constructor(@Inject(REGISTRATION) private readonly registration: Registration,
    @Inject(REGISTRATION_ORIGINS) private readonly origins: { api: string; client: string },
    @Optional() @Inject(ACCOUNT_SESSIONS) private readonly sessions?: Awaited<ReturnType<typeof accountSessions>>,
    @Optional() @Inject(SESSION_ORIGINS) private readonly trusted: readonly string[] = [],
    @Optional() @Inject(RECOVERY_SINK) private readonly offerRecovery?: RecoverySink) {}

  private origin(req: Request) {
    const origin = header(req, 'origin')
    if (origin !== this.origins.api && !this.trusted.includes(origin)) throw new ForbiddenException(genericAuthFailure)
  }

  private async run<T>(operation: () => Promise<T>) {
    try { return await operation() } catch (error) {
      if (error instanceof InvalidRegistration || error instanceof PasswordPolicyError) {
        throw new BadRequestException(genericAuthFailure)
      }
      throw new ServiceUnavailableException(genericAuthFailure, { cause: error })
    }
  }

  @Post('register')
  @HttpCode(202)
  async register(@Body() body: unknown, @Req() req: { ip: string }) {
    const input = fields(body, ['username', 'email', 'password', 'captcha', 'termsVersion', 'privacyVersion'])
    if (await this.run(() => this.registration.register(input, req.ip))) {
      await this.offerRecovery?.({ identifier: input.email, ip: req.ip })
    }
    return { message: genericAuthAccepted }
  }

  @Get('verify-email')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', verification.policy)
  verificationPage() {
    return verification.html.replace('CLIENT', () => this.origins.client)
  }

  @Post('verify-email')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async verify(@Body() body: unknown, @Req() req: Request) {
    this.origin(req)
    // Without a session the answer is the same for every link, so it says nothing about the link.
    const context = await this.run(async () => this.sessions?.context(cookie(req, accessCookie)))
    if (!context) throw new UnauthorizedException(genericAuthFailure)
    if (!this.sessions!.validCsrf(context.sessionId, header(req, 'x-csrf-token'))) throw new ForbiddenException(genericAuthFailure)
    const { token } = fields(body, ['token'])
    const eligibility = await this.run(() => this.registration.verify(context, token, req.ip))
    if (!eligibility) throw new BadRequestException(genericAuthFailure)
    return eligibility
  }

  @Get('reclaim-email')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', reclaim.policy)
  reclaimPage() {
    return reclaim.html
  }

  @Post('reclaim-email')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async reclaim(@Body() body: unknown, @Req() req: Request) {
    this.origin(req)
    const { token, confirm, ...rest } = body && typeof body === 'object' ? body as Record<string, unknown> : {}
    if (typeof token !== 'string' || confirm !== true || Object.keys(rest).length ||
        !await this.run(() => this.registration.confirmReclaim(token, req.ip))) throw new BadRequestException(genericAuthFailure)
  }

  @Post('resend-verification')
  @HttpCode(202)
  async resend(@Body() body: unknown, @Req() req: { ip: string }) {
    const { email } = fields(body, ['email'])
    await this.run(() => this.registration.resend(email, req.ip))
    return { message: genericAuthAccepted }
  }

  @Post('correct-unverified-email')
  @HttpCode(202)
  async correct(@Body() body: unknown, @Req() req: { ip: string }) {
    const { email, newEmail, password } = fields(body, ['email', 'newEmail', 'password'])
    await this.run(() => this.registration.correct(email, newEmail, password, req.ip))
    return { message: genericAuthAccepted }
  }
}
