import { randomUUID } from 'node:crypto'
import { ArgumentsHost, Catch, HttpException, ServiceUnavailableException } from '@nestjs/common'
import { BaseExceptionFilter } from '@nestjs/core'
import { overloadCause } from './admission'
import { log, occasionalLog } from './log'

export class ReadinessUnavailable extends ServiceUnavailableException {}

/** The answer carries the ID of its log record, so that a player's report leads to the cause. */
export const requestIdHeader = 'X-Request-Id'
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

@Catch()
export class RequestDiagnostics extends BaseExceptionFilter {
  private readonly logOverload = occasionalLog()

  catch(exception: unknown, host: ArgumentsHost) {
    const status = exception instanceof HttpException ? exception.getStatus()
      : this.isHttpError(exception) ? (exception as { statusCode: number }).statusCode : 500
    const failed = Number.isInteger(status) && status >= 500 && status <= 599
    // Controllers answer with generic errors and keep the reason as their cause. A refusal without one is ordinary.
    const cause = exception instanceof HttpException ? exception.cause : undefined
    const overload = overloadCause(exception instanceof HttpException ? exception.cause : exception)
    if (overload) {
      const response = host.switchToHttp().getResponse<{ headersSent: boolean, setHeader(name: string, value: string): void }>()
      if (!response.headersSent) response.setHeader('Retry-After', String(overload.retryAfterS))
      this.logOverload('overload', 'warn', 'core.auth_overloaded', { status, reason: overload.message })
    } else if ((failed || cause !== undefined) && !(exception instanceof ReadinessUnavailable)) {
      const http = host.switchToHttp(), request = http.getRequest<{ method: string, route?: { path: unknown } }>()
      const response = http.getResponse<{ headersSent: boolean, getHeader(name: string): unknown, setHeader(name: string, value: string): void }>()
      const path = request.route?.path
      // Express supplies the registered template here, independent of URL and parameter values.
      const route = typeof path === 'string' && /^\/[\w/:.-]{0,160}$/.test(path) ? path : null
      // An admin request has its ID from the start.
      const given = response.getHeader(requestIdHeader)
      const requestId = typeof given === 'string' ? given : randomUUID()
      if (!response.headersSent) response.setHeader(requestIdHeader, requestId)
      log(failed ? 'error' : 'warn', failed ? 'core.request_failed' : 'core.request_refused', {
        status, method: methods.has(request.method) ? request.method : 'OTHER', route, requestId,
      }, cause ?? exception)
    }
    super.catch(exception, host)
  }
}
