import { randomUUID } from 'node:crypto'
import { ArgumentsHost, Catch, HttpException, ServiceUnavailableException } from '@nestjs/common'
import { BaseExceptionFilter } from '@nestjs/core'
import { errorCategory } from './diagnostics'

export class ReadinessUnavailable extends ServiceUnavailableException {}

const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

@Catch()
export class RequestDiagnostics extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const status = exception instanceof HttpException ? exception.getStatus()
      : this.isHttpError(exception) ? (exception as { statusCode: number }).statusCode : 500
    if (Number.isInteger(status) && status >= 500 && status <= 599 && !(exception instanceof ReadinessUnavailable)) {
      const request = host.switchToHttp().getRequest<{ method: string, route?: { path: unknown } }>()
      const path = request.route?.path
      // Express supplies the registered template here, independent of URL and parameter values.
      const route = typeof path === 'string' && /^\/[\w/:.-]{0,160}$/.test(path) ? path : null
      process.stderr.write(JSON.stringify({
        level: 'error', event: 'core.request_failed', status,
        method: methods.has(request.method) ? request.method : 'OTHER',
        route, requestId: randomUUID(), category: errorCategory(exception),
      }) + '\n')
    }
    super.catch(exception, host)
  }
}
