export type ApiErrorKind =
  /** No live staff session. */
  | 'unauthenticated'
  /** Signed in, but not allowed. */
  | 'forbidden'
  | 'not-found'
  | 'invalid'
  | 'limited'
  /** The second factor of this session is too old for a command. */
  | 'unproven'
  /** Core answers, but a source that it needs does not. */
  | 'unavailable'
  /** Core did not answer at all, or not in time. */
  | 'unreachable'
  /** Core answered something that this version of the site does not understand. */
  | 'unexpected'

const messages: Record<ApiErrorKind, string> = {
  unauthenticated: 'Your session has ended. Sign in again.',
  forbidden: 'Your role does not allow this.',
  'not-found': 'There is no such record.',
  invalid: 'Core did not accept this request.',
  unproven: 'Core needs a new code from your authenticator app.',
  limited: 'Too many requests. Wait a moment.',
  unavailable: 'Core cannot read this right now.',
  unreachable: 'Core does not answer. Check your connection.',
  unexpected: 'Core gave an answer that this page does not understand. Reload the page.',
}

/** The message is always one of the fixed texts above. What Core or the browser said never reaches the screen. */
export class ApiError extends Error {
  override name = 'ApiError'
  constructor(readonly kind: ApiErrorKind, readonly details: { status?: number; requestId?: string; retryAfterMs?: number } = {}) {
    super(messages[kind])
  }

  /** Whether the same request can succeed later without a change. */
  get temporary() { return this.kind === 'limited' || this.kind === 'unavailable' || this.kind === 'unreachable' }
}

export function kindOfStatus(status: number): ApiErrorKind {
  switch (status) {
    case 400: case 409: return 'invalid'
    case 401: return 'unauthenticated'
    case 403: return 'forbidden'
    case 404: return 'not-found'
    case 428: return 'unproven'
    case 429: return 'limited'
    case 502: case 503: case 504: return 'unavailable'
    default: return 'unexpected'
  }
}
