import { createHash } from 'node:crypto'
import {
  BadRequestException, Body, Controller, Get, Header, HttpCode, Inject, Optional, Post, Req, Res, ServiceUnavailableException,
} from '@nestjs/common'
import { genericAuthAccepted, genericAuthFailure } from '../auth/abuse'
import { PasswordPolicyError } from '../auth/password'
import { InvalidRegistration, type manualRegistration } from './service'

import type { RecoverySink } from '../account-lifecycle/service'
import { RECOVERY_SINK, type Response } from '../sessions/controller'

export const REGISTRATION = Symbol('Local registration')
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

const verificationScript = `
const token = new URLSearchParams(location.hash.slice(1)).get('token');
history.replaceState(null, '', location.pathname);
const button = document.querySelector('button');
const result = document.querySelector('[role=status]');
button.disabled = !token;
if (!token) result.textContent = 'This verification link is incomplete.';
button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    const response = await fetch(location.pathname, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    });
    result.textContent = response.ok ? 'Your Salimon email has been verified.' : 'This verification could not be completed.';
    button.disabled = response.ok || response.status === 400;
  } catch {
    result.textContent = 'The service is temporarily unavailable. Try again.';
    button.disabled = false;
  }
});`
const verificationScriptHash = createHash('sha256').update(verificationScript).digest('base64')

@Controller('auth')
export class RegistrationController {
  constructor(@Inject(REGISTRATION) private readonly registration: Registration,
    @Optional() @Inject(RECOVERY_SINK) private readonly offerRecovery?: RecoverySink) {}

  private async run<T>(operation: () => Promise<T>) {
    try { return await operation() } catch (error) {
      if (error instanceof InvalidRegistration || error instanceof PasswordPolicyError) {
        throw new BadRequestException(genericAuthFailure)
      }
      throw new ServiceUnavailableException(genericAuthFailure)
    }
  }

  @Post('register')
  @HttpCode(202)
  async register(@Body() body: unknown, @Req() req: { ip: string }, @Res({ passthrough: true }) res: Response) {
    const input = fields(body, ['username', 'email', 'password', 'captcha', 'termsVersion', 'privacyVersion'])
    if (await this.run(() => this.registration.register(input, req.ip))) {
      res.once('finish', () => this.offerRecovery?.({ identifier: input.email, ip: req.ip }))
    }
    return { message: genericAuthAccepted }
  }

  @Get('verify-email')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', `default-src 'none'; script-src 'sha256-${verificationScriptHash}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`)
  verificationPage() {
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Verify your Salimon email</title><main><h1>Verify your Salimon email</h1>
<button type="button" disabled>Verify email</button><p role="status"></p>
<noscript>JavaScript is required to verify this link.</noscript></main><script>${verificationScript}</script></html>`
  }

  @Post('verify-email')
  @HttpCode(200)
  async verify(@Body() body: unknown, @Req() req: { ip: string }) {
    const { token } = fields(body, ['token'])
    const eligibility = await this.run(() => this.registration.verify(token, req.ip))
    if (!eligibility) throw new BadRequestException(genericAuthFailure)
    return eligibility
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
