import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Header, HttpCode,
  Inject, Post, Query, Req, Res, ServiceUnavailableException,
} from '@nestjs/common'
import { overloadCause } from '../admission'
import { genericAuthFailure } from '../auth/abuse'
import {
  ACCOUNT_SESSIONS, SESSION_ORIGINS, accessCookie, cookie, header, writeCookies, type Request, type Response,
} from '../sessions/controller'
import type { accountSessions } from '../sessions/service'
import { log } from '../log'
import { isReturnEntry, returnEntry, type localOidc, type ReturnEntry } from './service'

export const OIDC = Symbol('Local OIDC')
export const OIDC_CLIENT_ORIGIN = Symbol('OIDC client origin')
const browserCookie = '__Host-salimon-oidc-browser'
const ticketCookie = '__Host-salimon-oidc-ticket'
const shortCookie = 'Path=/; Secure; HttpOnly; SameSite=Lax'
const noTicket = `${ticketCookie}=; ${shortCookie}; Max-Age=0`
/** The only addresses that Core returns a browser to. Requests choose one by name and never supply an address. */
const returnPaths: Readonly<Record<ReturnEntry, string>> = {
  game: '/auth/google/return', 'account-preview': '/account-preview/google/return',
}
/** A hint for the client's first message. It proves nothing, and the client asks Core for the state. */
type ReturnHint = 'signed-in' | 'registration' | 'canceled' | 'failed'
type Sessions = Awaited<ReturnType<typeof accountSessions>>

function field(body: unknown, name: string) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(body, name)) return ''
  const value = (body as Record<string, unknown>)[name]
  return typeof value === 'string' ? value : ''
}

@Controller('auth')
export class OidcController {
  constructor(
    @Inject(OIDC) private readonly oidc: ReturnType<typeof localOidc>,
    @Inject(ACCOUNT_SESSIONS) private readonly sessions: Sessions,
    @Inject(SESSION_ORIGINS) private readonly origins: readonly string[],
    @Inject(OIDC_CLIENT_ORIGIN) private readonly clientOrigin: string,
  ) {}

  private origin(req: Request) {
    if (!this.origins.includes(header(req, 'origin'))) throw new ForbiddenException(genericAuthFailure)
  }

  private async current(req: Request) {
    const context = await this.safe(() => this.sessions.context(cookie(req, accessCookie)))
    if (!context || !this.sessions.validCsrf(context.sessionId, header(req, 'x-csrf-token'))) {
      throw new ForbiddenException(genericAuthFailure)
    }
    return { accountId: context.accountId, sessionId: context.sessionId }
  }

  private async safe<T>(run: () => Promise<T>) {
    try { return await run() } catch (cause) {
      if (overloadCause(cause)) throw new ServiceUnavailableException(genericAuthFailure, { cause })
      throw new BadRequestException(genericAuthFailure, { cause })
    }
  }

  private async begin(mode: 'login' | 'link', body: unknown, req: Request, res: Response) {
    this.origin(req)
    const context = mode === 'link' ? await this.current(req) : undefined
    const requested = mode === 'login' && body && typeof body === 'object' && Object.hasOwn(body, 'returnTo')
      ? (body as { returnTo: unknown }).returnTo : undefined
    if (requested !== undefined && !isReturnEntry(requested)) throw new BadRequestException(genericAuthFailure)
    const returnTo = requested && { origin: header(req, 'origin'), entry: requested }
    const pending = await this.safe(() =>
      this.oidc.begin(mode, cookie(req, browserCookie), field(body, 'captcha'), req.ip, context, returnTo))
    if (!pending) throw new BadRequestException(genericAuthFailure)
    // A new sign-in replaces a registration that this browser has not finished.
    res.setHeader('Set-Cookie', [`${browserCookie}=${pending.browser}; ${shortCookie}; Max-Age=1800`,
      ...(returnTo ? [noTicket] : [])])
    return { authorizationUrl: pending.url }
  }

  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Post('google')
  @HttpCode(200)
  beginLogin(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.begin('login', body, req, res)
  }

  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Post('google/link')
  @HttpCode(200)
  beginLink(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.begin('link', body, req, res)
  }

  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Get('google/callback')
  async callback(@Query() query: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const entry = returnEntry(field(query, 'state'))
    if (entry) return this.returnToClient(entry, query, req, res)
    const result = await this.safe(() => this.oidc.callback(
      field(query, 'state'), field(query, 'code'), cookie(req, browserCookie), req.ip,
    ))
    if (!result) throw new BadRequestException(genericAuthFailure)
    if (result.kind === 'signed-in') {
      writeCookies(res, result.credentials.access, result.credentials.refresh)
      return { outcome: result.kind }
    }
    res.setHeader('Set-Cookie', [`${ticketCookie}=${result.ticket}; ${shortCookie}; Max-Age=900`])
    return { outcome: result.kind }
  }

  /** Finish a browser sign-in. Every outcome leads back to the client, which can start again. */
  private async returnToClient(entry: ReturnEntry, query: unknown, req: Request, res: Response) {
    const state = field(query, 'state'), browser = cookie(req, browserCookie)
    let origin = this.clientOrigin
    let hint: ReturnHint = 'failed'
    try {
      const started = await this.oidc.returnOrigin(state, browser)
      // The configuration may have changed since the sign-in started.
      if (started && this.origins.includes(started)) origin = started
      if (field(query, 'error')) {
        await this.oidc.abandon(state, browser)
        if (field(query, 'error') === 'access_denied') hint = 'canceled'
      } else {
        const result = await this.oidc.callback(state, field(query, 'code'), browser, req.ip)
        if (result?.kind === 'signed-in') {
          writeCookies(res, result.credentials.access, result.credentials.refresh, [noTicket])
          hint = 'signed-in'
        } else if (result?.kind === 'registration') {
          res.setHeader('Set-Cookie', [`${ticketCookie}=${result.ticket}; ${shortCookie}; Max-Age=900`])
          hint = 'registration'
        }
      }
    } catch (error) {
      log('warn', 'core.google_return_failed', {}, error)
    }
    res.status(303)
    res.setHeader('Location', `${origin}${returnPaths[entry]}?google=${hint}`)
  }

  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Get('google/pending')
  async pending(@Req() req: Request) {
    if (req.headers.origin !== undefined) this.origin(req)
    try {
      return { pending: await this.oidc.pendingRegistration(cookie(req, ticketCookie), cookie(req, browserCookie)) }
    } catch (cause) { throw new ServiceUnavailableException(genericAuthFailure, { cause }) }
  }

  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Post('complete-registration')
  @HttpCode(201)
  async register(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.origin(req)
    const credentials = await this.safe(() => this.oidc.register(cookie(req, ticketCookie), cookie(req, browserCookie), {
      username: field(body, 'username'), termsVersion: field(body, 'termsVersion'), privacyVersion: field(body, 'privacyVersion'),
    }, req.ip))
    if (!credentials) throw new BadRequestException(genericAuthFailure)
    writeCookies(res, credentials.access, credentials.refresh, [noTicket])
    return { outcome: 'registered' }
  }

  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Post('google/link/complete')
  @HttpCode(204)
  async completeLink(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.origin(req)
    const context = await this.current(req)
    if (!await this.safe(() => this.oidc.link(cookie(req, ticketCookie), cookie(req, browserCookie), context))) {
      throw new BadRequestException(genericAuthFailure)
    }
    res.setHeader('Set-Cookie', [noTicket])
  }

  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Delete('google/link')
  @HttpCode(204)
  async unlink(@Req() req: Request) {
    this.origin(req)
    const context = await this.current(req)
    if (!await this.safe(() => this.oidc.unlink(context))) throw new BadRequestException(genericAuthFailure)
  }
}
