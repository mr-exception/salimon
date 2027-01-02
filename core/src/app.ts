import 'reflect-metadata'
import { Controller, DynamicModule, Get, Inject, Module, OnApplicationShutdown, Optional } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { REGISTRATION, REGISTRATION_ORIGINS, RegistrationController } from './registration/controller'
import { manualRegistration, type RegistrationOptions } from './registration/service'
import { ApiOkResponse, ApiServiceUnavailableResponse, DocumentBuilder, SwaggerModule } from '@nestjs/swagger'
import { MongoClient } from 'mongodb'
import { clientAddress } from './admission'
import type { CoreConfig } from './config'
import { BlockList, isIP } from 'node:net'
import { TLSSocket } from 'node:tls'
import { loadAuthRuntimeConfig } from './auth/runtime-config'
import { authAbuse } from './auth/abuse'
import { AuthWork, authAdmission, providerBudget, type AuthLoadLimits } from './auth/load'
import { limitPasswordWork, pwnedPasswordsRange } from './auth/password'
import { turnstileSiteverify, turnstileValidator } from './auth/turnstile'
import { utcClock } from './accounts/lifecycle'
import { openAccountRepository } from './accounts/repository'
import { googleProvider } from './oidc/provider'
import { embeddedMail, loadEmbeddedMailConfig, type EmbeddedMail } from './mail/embedded'
import { createOutbox } from './mail/outbox'
import { ACCOUNT_SESSIONS, RECOVERY_SINK, SESSION_ORIGINS, SessionController } from './sessions/controller'
import { databaseAccess } from './sessions/access-feed'
import { liveAccess } from './sessions/live-access'
import { accountSessions, type SessionOptions } from './sessions/service'
import { ACCOUNT_PASSWORDS, PASSWORD_API_ORIGIN, PasswordController } from './passwords/controller'
import { accountPasswords, type PasswordOptions } from './passwords/service'
import { ACCOUNT_EMAIL_CHANGES, EMAIL_CHANGE_API_ORIGIN, EmailChangeController } from './email-change/controller'
import { accountEmailChanges, type EmailChangeOptions } from './email-change/service'
import { OIDC, OIDC_CLIENT_ORIGIN, OidcController } from './oidc/controller'
import { localOidc, type OidcOptions } from './oidc/service'

import { databaseErrorCategory, readinessCategory } from './diagnostics'
import { healthLog, type HealthSources } from './health-log'
import { log, occasionalLog } from './log'
import { ReadinessUnavailable, RequestDiagnostics, requestIdHeader } from './request-diagnostics'

import { ACCOUNT_LIFECYCLE, LIFECYCLE_API_ORIGIN, AccountLifecycleController } from './account-lifecycle/controller'
import { accountLifecycle, type LifecycleOptions } from './account-lifecycle/service'
import { adminAnswers, isAdminPath } from './admin/access'
import { loadAdminConfig } from './admin/config'
import { adminModule, type AdminOptions } from './admin/module'
import { adminRepository } from './admin/repository'
import { attachGameplayGateway, type GameplayTransport } from './gameplay-network/gateway'
import type { CoreSimulation } from './simulation/runtime'

const DATABASE = Symbol('Core database')
const EMBEDDED_MAIL = Symbol('Core embedded mail')
const SIMULATION = Symbol('Core simulation')
const HEALTH_LOG = Symbol('Core health log')
const prefix = 'api/v1'
/** Admin requests at once, in all and for one client address. A page of the Backoffice asks for a few things together. */
const adminLoad = { requestsPerClientPerMinute: 480, concurrentRequests: 12, concurrentRequestsPerClient: 8 }

class Database implements OnApplicationShutdown {
  private readonly client: MongoClient
  private pendingProbe?: Promise<boolean>
  private shuttingDown = false
  private failure?: { category: string, loggedAt: number }
  constructor(private readonly config: CoreConfig) {
    this.client = new MongoClient(config.mongodbUri, { serverSelectionTimeoutMS: 1000, connectTimeoutMS: 1000 })
  }

  ready(): Promise<boolean> {
    if (this.shuttingDown) return Promise.resolve(false)
    return this.pendingProbe ??= this.checkReadiness().finally(async () => {
      this.pendingProbe = undefined
      // Initial TLS file reads or SRV resolution can finish after the first close.
      if (this.shuttingDown) await this.client.close()
    })
  }

  private async checkReadiness() {
    let category: string | undefined
    let cause: unknown
    try {
      const reply = await this.client.db(this.config.mongodbDatabase).command(
        { hello: 1 }, { readPreference: 'primary', timeoutMS: 1000 },
      )
      category = readinessCategory(reply)
    } catch (error) {
      const { tlsCAFile, ca } = this.client.options
      category = databaseErrorCategory(error, tlsCAFile, ca)
      cause = error
    }
    if (this.shuttingDown) return false
    const previous = this.failure
    if (!category) {
      if (previous) {
        this.failure = undefined
        log('info', 'core.database_readiness_recovered')
      }
      return true
    }
    const now = performance.now()
    if (previous?.category !== category || now - previous.loggedAt >= 60_000) {
      this.failure = { category, loggedAt: now }
      log('warn', 'core.database_readiness_failed', { category }, cause)
    }
    return false
  }

  async onApplicationShutdown() {
    this.shuttingDown = true
    await this.client.close()
  }
}

@Controller('health')
class HealthController {
  private readonly logUnready = occasionalLog()
  constructor(@Inject(DATABASE) private readonly database: Database,
    @Inject(EMBEDDED_MAIL) private readonly mail: Pick<EmbeddedMail, 'states'>,
    @Optional() @Inject(SIMULATION) private readonly simulation?: CoreSimulation) {}

  @Get('live')
  @ApiOkResponse({ description: 'The Core process can serve HTTP.' })
  live() {
    return { status: 'live' }
  }

  @Get('ready')
  @ApiOkResponse({ description: 'A writable MongoDB replica-set primary is reachable.' })
  @ApiServiceUnavailableResponse({ description: 'The database is unavailable or has no writable replica-set primary.' })
  async ready() {
    if (!await this.database.ready()) {
      throw new ReadinessUnavailable({ status: 'not_ready', database: 'unavailable' })
    }
    if (this.simulation && !this.simulation.ready()) {
      this.logUnready('simulation', 'warn', 'core.simulation_not_ready', { regions: this.simulation.metrics?.() })
      throw new ReadinessUnavailable({ status: 'not_ready', database: 'ready', simulation: 'unavailable' })
    }
    // Players can go on without mail, and a restart would not bring it back. So this only informs.
    const mail = this.mail.states()
    return { status: 'ready', database: 'ready', ...(Object.keys(mail).length && { mail }) }
  }
}

@Module({})
class CoreModule {}

export async function createApp(
  config: CoreConfig, registration?: Omit<RegistrationOptions, 'apiOrigin'>, sessions?: SessionOptions, oidc?: OidcOptions, passwords?: PasswordOptions,
  emailChange?: EmailChangeOptions, lifecycle?: LifecycleOptions, admin?: AdminOptions,
) {
  if ((registration || sessions) && (config.mode === 'production' || config.host !== '127.0.0.1')) {
    throw Error('Injected auth composition requires a local Core process')
  }
  return assembleApp(config, registration, sessions, oidc, passwords, emailChange, lifecycle, undefined, undefined, undefined, admin)
}

export async function createRuntimeApp(config: CoreConfig, env: NodeJS.ProcessEnv, simulation?: CoreSimulation,
  gameplay?: GameplayTransport) {
  const auth = loadAuthRuntimeConfig(env, config)
  const mailConfig = loadEmbeddedMailConfig(env, config)
  const adminConfig = loadAdminConfig(env, config)
  if (gameplay && (!auth || !simulation)) throw Error('Gameplay transport requires authentication and live simulation')
  if (!auth) return assembleApp(config, undefined, undefined, undefined, undefined, undefined, undefined, undefined, simulation)
  const repository = await openAccountRepository(config)
  try {
    await repository.verifyRuntimeSchema()
    const staff = adminConfig && adminRepository(repository)
    await staff?.verifyRuntimeSchema()
    const secrets = auth.secrets
    const abuseKey = secrets.AUTH_ABUSE_KEY
    const outbox = createOutbox(repository.models, secrets.MAIL_PAYLOAD_KEY, secrets.MAIL_SUPPRESSION_KEY)
    const abuse = authAbuse(repository.models, abuseKey)
    limitPasswordWork({ running: auth.load.passwordOperations, waiting: auth.load.queuedPasswordOperations, waitMs: auth.load.passwordQueueMs })
    const external = providerBudget(auth.load)
    const validateCaptcha = turnstileValidator(external(turnstileSiteverify(auth.turnstileSecret)), abuse.claimCaptcha, auth.turnstileHostname)
    const screenPassword = external(pwnedPasswordsRange())
    const google = googleProvider(auth.googleClientId, auth.googleClientSecret)
    const policy = { termsVersion: auth.termsVersion, privacyVersion: auth.privacyVersion }
    const registration = { repository, outbox, abuseKey, screenPassword, validateCaptcha, ...policy }
    const sessions = { repository, keyring: auth.keyring, abuseKey, csrfKey: secrets.AUTH_CSRF_KEY, validateCaptcha,
      securityOutbox: outbox }
    const oidc = { repository, provider: { ...google, exchange: external(google.exchange), signingKey: external(google.signingKey) }, callbackUrl: auth.callbackUrl,
      flowKey: secrets.AUTH_OIDC_FLOW_KEY, outbox, ...policy }
    const lifecycle = { outbox, screenPassword, ingressKey: secrets.MAIL_PAYLOAD_KEY }
    const trusted = new BlockList()
    if (auth.trustedProxyIps.length) {
      for (const address of auth.trustedProxyIps) trusted.addAddress(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
    }
    // The only trusted hop is the immediate ingress address. The ingress must replace client forwarding headers.
    const trustProxy = (address: string, hop: number) => hop === 0 &&
      trusted.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
    return await assembleApp(config, registration, sessions, oidc, lifecycle, { outbox }, lifecycle,
      { close: repository.close, trustProxy, load: auth.load, mail: embeddedMail(mailConfig, { repository, outbox, apiOrigin: config.apiPublicUrl }) }, simulation, gameplay,
      staff ? { accounts: repository, repository: staff, config: adminConfig, screenPassword, live: () => simulation?.observe?.() ?? null } : undefined)
  } catch (error) {
    await repository.close().catch(() => undefined)
    throw error
  }
}

const RUNTIME_AUTH = Symbol('Core runtime auth lifecycle')

async function assembleApp(
  config: CoreConfig, registration?: Omit<RegistrationOptions, 'apiOrigin'>, sessions?: SessionOptions, oidc?: OidcOptions,
  passwords?: PasswordOptions, emailChange?: EmailChangeOptions, lifecycle?: LifecycleOptions,
  runtime?: { close: () => Promise<void>; trustProxy: (address: string, hop: number) => boolean; load: AuthLoadLimits; mail: EmbeddedMail },
  simulation?: CoreSimulation, gameplay?: GameplayTransport, adminOptions?: AdminOptions,
) {
  if (lifecycle && !sessions) throw new Error('Account lifecycle composition requires local account sessions')
  if (emailChange && !sessions) throw new Error('Email change composition requires local account sessions')
  if (passwords && !sessions) throw new Error('Password composition requires local account sessions')
  if (adminOptions && !sessions) throw new Error('Administration requires account sessions')
  if (oidc && (!sessions || sessions.repository !== oidc.repository)) {
    throw new Error('OIDC requires the local session repository')
  }
  let gameplayGateway: ReturnType<typeof attachGameplayGateway> | undefined
  let access: ReturnType<typeof liveAccess> | undefined
  let opened: Database | undefined
  const openDatabase = () => opened ??= new Database(config)
  const healthSources: HealthSources = { database: () => openDatabase().ready(), simulation, mail: () => runtime?.mail.states() ?? {} }
  const module: DynamicModule = {
    module: CoreModule,
    controllers: [HealthController],
    providers: [{ provide: DATABASE, useFactory: openDatabase }],
  }
  if (simulation) module.providers!.push({ provide: SIMULATION, useValue: {
    ready: () => simulation.ready(),
    metrics: () => simulation.metrics?.(),
    onApplicationBootstrap: () => simulation.start(),
    // Nest ends the process after a failed hook and says nothing about it.
    beforeApplicationShutdown: () => simulation.close().catch(error => {
      log('error', 'core.simulation_close_failed', {}, error)
      throw error
    }),
  } })
  if (gameplay) module.providers!.push({ provide: Symbol('Gameplay transport'), useValue: {
    beforeApplicationShutdown: async () => {
      gameplayGateway?.close()
      await access?.close()
    },
  } })
  if (runtime) module.providers!.push({ provide: RUNTIME_AUTH, useValue: { onApplicationShutdown: runtime.close } })
  // This phase of the shutdown ends before the one that closes the accounts.
  module.providers!.push({ provide: EMBEDDED_MAIL, useValue: {
    start: () => runtime?.mail.start(), states: () => runtime?.mail.states() ?? {}, beforeApplicationShutdown: () => runtime?.mail.close(),
  } })
  module.providers!.push({ provide: HEALTH_LOG, useFactory: () => {
    const health = healthLog(healthSources)
    return { start: health.start, beforeApplicationShutdown: health.stop }
  } })
  if (registration) {
    module.controllers!.push(RegistrationController)
    module.providers!.push({
      provide: REGISTRATION, useFactory: () => manualRegistration({ ...registration, apiOrigin: config.apiPublicUrl }),
    }, { provide: REGISTRATION_ORIGINS, useValue: { api: config.apiPublicUrl, client: config.clientPublicUrl } })
  }
  if (sessions) {
    module.controllers!.push(SessionController)
    module.providers!.push(
      { provide: ACCOUNT_SESSIONS, useFactory: () => accountSessions({
        ...sessions, securityOutbox: sessions.securityOutbox ?? oidc?.outbox ?? registration?.outbox ??
          passwords?.outbox ?? emailChange?.outbox ?? lifecycle?.outbox,
      }) },
      { provide: SESSION_ORIGINS, useValue: config.corsOrigins },
    )
  }
  if (passwords && sessions) {
    module.controllers!.push(PasswordController)
    module.providers!.push(
      { provide: ACCOUNT_PASSWORDS, useFactory: () =>
        accountPasswords(sessions.repository, sessions.abuseKey, config.apiPublicUrl, passwords, sessions.clock) },
      { provide: PASSWORD_API_ORIGIN, useValue: config.apiPublicUrl },
    )
  }
  if (emailChange && sessions) {
    module.controllers!.push(EmailChangeController)
    module.providers!.push(
      { provide: ACCOUNT_EMAIL_CHANGES, useFactory: () =>
        accountEmailChanges(sessions.repository, sessions.abuseKey, config.apiPublicUrl, emailChange, sessions.clock) },
      { provide: EMAIL_CHANGE_API_ORIGIN, useValue: config.apiPublicUrl },
    )
  }
  const lifecycleService = lifecycle && sessions
    ? accountLifecycle(sessions.repository, sessions.abuseKey, config.apiPublicUrl, lifecycle, sessions.clock) : undefined
  if (lifecycleService) {
    module.controllers!.push(AccountLifecycleController)
    module.providers!.push(
      { provide: ACCOUNT_LIFECYCLE, useValue: lifecycleService },
      { provide: LIFECYCLE_API_ORIGIN, useValue: config.apiPublicUrl },
      { provide: RECOVERY_SINK, useValue: lifecycleService.offerRecovery },
    )
  }
  if (oidc && sessions) {
    module.controllers!.push(OidcController)
    module.providers!.push({ provide: OIDC_CLIENT_ORIGIN, useValue: config.clientPublicUrl }, {
      provide: OIDC, inject: [ACCOUNT_SESSIONS],
      useFactory: (auth: Awaited<ReturnType<typeof accountSessions>>) =>
        localOidc(oidc, auth, config.apiPublicUrl, sessions.abuseKey, sessions.validateCaptcha, lifecycleService?.offerRecovery),
    })
  }
  const admin = adminOptions && await adminModule({ health: healthSources, ...adminOptions })
  if (admin) {
    module.controllers!.push(...admin.controllers)
    module.providers!.push(...admin.providers)
  }
  // Keep the default Nest logger disabled, because it prints messages as they are. The filter logs safe fields and delegates responses to Nest.
  const app = await NestFactory.create<NestExpressApplication>(module, { logger: false, abortOnError: false, bodyParser: false })
  app.useGlobalFilters(new RequestDiagnostics(app.getHttpAdapter()))
  app.getHttpAdapter().getInstance().disable('x-powered-by')
  // First, so that a browser can read every refusal. A preflight ends here.
  const cors = { origin: config.corsOrigins, exposedHeaders: [requestIdHeader, 'Retry-After'], ...(sessions ? { credentials: true } : {}) }
  // Neither side's origin gets an answer from the routes of the other.
  if (admin) app.enableCors((request: { path: string }, done: (error: null, options: typeof cors) => void) =>
    done(null, isAdminPath(request.path) ? { ...cors, origin: [admin.origin] } : cors))
  else app.enableCors(cors)
  if (admin) {
    app.use('/' + prefix + '/admin', adminAnswers)
    app.useGlobalGuards(admin.guard)
  }
  if (runtime) {
    app.set('trust proxy', runtime.trustProxy)
    app.useGlobalInterceptors(new AuthWork())
    // Staff have places of their own, so neither side can use up those of the other.
    for (const [path, load] of [['/auth', runtime.load], ...admin ? [['/admin', { ...runtime.load, ...adminLoad }] as const] : []] as const) {
      app.use('/' + prefix + path, authAdmission(load, runtime.trustProxy))
      app.use('/' + prefix + path, (request: { secure: boolean },
        response: { status(code: number): { json(body: unknown): void } }, next: () => void) => {
        if (request.secure) next()
        else response.status(403).json({ statusCode: 403, message: 'HTTPS required.' })
      })
    }
  }
  if (registration || sessions) app.useBodyParser('json', { limit: '8kb' })
  app.setGlobalPrefix(prefix)
  if (config.openApi) {
    const description = new DocumentBuilder().setTitle('Salimon Core').setVersion('1').build()
    SwaggerModule.setup('docs', app, () => SwaggerModule.createDocument(app, description), {
      useGlobalPrefix: true, raw: ['json'], swaggerOptions: { supportedSubmitMethods: [] },
    })
  }
  if (gameplay && simulation && sessions) {
    const authority = gameplay.authority
    const sessionService = app.get<Awaited<ReturnType<typeof accountSessions>>>(ACCOUNT_SESSIONS)
    try {
      const { repository, clock = utcClock } = sessions, { revalidateMs, ownerRequestMs } = gameplay.limits
      const live = access = liveAccess({ source: databaseAccess(repository.database, clock), clock, listen: repository.onAccessChange,
        revalidateMs, timeoutMs: ownerRequestMs })
      gameplayGateway = attachGameplayGateway(app.getHttpServer(), {
        limits: gameplay.limits, origins: config.corsOrigins,
        authenticate: async token => {
          const claims = sessionService.claims(token)
          return claims && live.open(claims)
        },
        // Traefik forwards an upgrade over TLS as `wss`.
        secure: request => (request.socket instanceof TLSSocket && request.socket.encrypted) ||
          (['https', 'wss'].includes(String(request.headers['x-forwarded-proto'])) &&
            runtime?.trustProxy(request.socket.remoteAddress ?? '', 0) === true),
        clientAddress: request => clientAddress(request, runtime?.trustProxy ?? (() => false)),
        authority: {
          ready: () => simulation.ready() && authority.ready(),
          admit: (connection, command) => authority.admit(connection, command),
          observe: connection => authority.observe(connection),
          onPublished: authority.onPublished?.bind(authority),
          windows: authority.windows,
          definition: authority.definition?.bind(authority),
        },
      })
    } catch (error) {
      await app.close()
      throw error
    }
  }
  return app
}

/** Start the mail roles that this Core runs itself. Call it after Core listens, so that a Core that cannot start sends nothing. */
export function startEmbeddedMail(app: NestExpressApplication): void {
  app.get<Pick<EmbeddedMail, 'start'>>(EMBEDDED_MAIL).start()
}

/** Log a summary of this Core at a fixed interval until it stops. */
export function startHealthLog(app: NestExpressApplication, intervalSeconds: number): void {
  app.get<Pick<ReturnType<typeof healthLog>, 'start'>>(HEALTH_LOG).start(intervalSeconds)
}

export function probeDatabaseAtStartup(app: NestExpressApplication): void {
  const database = app.get<Database>(DATABASE)
  void database.ready().catch(error => log('warn', 'core.database_readiness_failed', {}, error))
}
