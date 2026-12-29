import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { finalize, type Observable } from 'rxjs'
import { clientAddress, clientKeys, windowedCounter, workQueue, workSlots } from '../admission'
import { occasionalLog } from '../log'
import { genericAuthFailure } from './abuse'
import { passwordWork } from './password'

/** The environment variables of the overload limits, their defaults and what they accept. */
export const authLoadSettings = {
  requestsPerClientPerMinute: ['AUTH_REQUESTS_PER_CLIENT_PER_MINUTE', 120, 100_000],
  concurrentRequests: ['AUTH_CONCURRENT_REQUESTS', 24, 1000],
  concurrentRequestsPerClient: ['AUTH_CONCURRENT_REQUESTS_PER_CLIENT', 4, 1000],
  passwordOperations: ['AUTH_PASSWORD_OPERATIONS', passwordWork.running, 64],
  queuedPasswordOperations: ['AUTH_QUEUED_PASSWORD_OPERATIONS', passwordWork.waiting, 1000],
  passwordQueueMs: ['AUTH_PASSWORD_QUEUE_MS', passwordWork.waitMs, 30_000],
  providerRequests: ['AUTH_PROVIDER_REQUESTS', 4, 100],
} as const
export type AuthLoadLimits = Readonly<Record<keyof typeof authLoadSettings, number>>

/** A client that sends its request slower than this gives its place back. */
const bodyMs = 10_000
const held = Symbol('Auth request place')
type Held = IncomingMessage & { [held]?: { enter(): () => void } }

/** Requests to Google, Cloudflare and the password screening share one budget. Waiting is short and bounded. */
export function providerBudget(limits: AuthLoadLimits) {
  const queue = workQueue({ running: limits.providerRequests, waiting: 2 * limits.providerRequests, waitMs: 3000 })
  return <A extends unknown[], R>(request: (...args: A) => Promise<R>) => (...args: A) => queue.run(() => request(...args))
}

/** Admits a request before its body is read and before anything asks the database. */
export function authAdmission(limits: AuthLoadLimits, trustProxy: (address: string, hop: number) => boolean) {
  const clientKey = clientKeys()
  const requests = windowedCounter(limits.requestsPerClientPerMinute, 60_000)
  const places = workSlots(limits.concurrentRequests, limits.concurrentRequestsPerClient)
  const logRefusal = occasionalLog()

  function refuse(response: ServerResponse, status: 429 | 503, cause: string, retryAfterMs: number) {
    logRefusal(cause, 'warn', 'core.auth_refused', { status, cause, running: places.used() })
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': Math.ceil(retryAfterMs / 1000),
      // The body stays unread, so the connection cannot serve another request.
      Connection: 'close',
    }).end(JSON.stringify({ statusCode: status, message: genericAuthFailure }))
  }

  return (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const client = clientKey(clientAddress(request, trustProxy))
    const waitMs = requests.take(client)
    if (waitMs) return refuse(response, 429, 'client_rate', waitMs)
    const release = places.take(client)
    if (typeof release === 'string') {
      return refuse(response, release === 'key' ? 429 : 503, release === 'key' ? 'client_requests' : 'requests', 1000)
    }
    let working = 0, closed = false
    const settle = () => { if (closed && !working) release() }
    // A client can leave while its request is still being worked on. Both have to end.
    ;(request as Held)[held] = { enter() { working++; return () => { working--; settle() } } }
    const slowBody = setTimeout(() => { if (!request.complete) request.destroy() }, bodyMs)
    slowBody.unref()
    response.once('close', () => { clearTimeout(slowBody); closed = true; settle() })
    next()
  }
}

/** Tells the admission how long a handler really runs. */
@Injectable()
export class AuthWork implements NestInterceptor {
  intercept(context: ExecutionContext, handler: CallHandler): Observable<unknown> {
    const leave = context.switchToHttp().getRequest<Held>()[held]?.enter()
    return leave ? handler.handle().pipe(finalize(leave)) : handler.handle()
  }
}
