/** Diagnostics for the browser console. Nothing here leaves the computer of the player.
 *
 * Name the step that failed and pass its error. Never pass a token, a password, a mail address or a request body, because players
 * share pictures of their console. `connectionId` and `requestId` are safe, and they find the matching records in Core's log. */
export function report(level: 'info' | 'warn' | 'error', event: string, details: Readonly<Record<string, unknown>> = {}, ...error: [error?: unknown]) {
  console[level](`[salimon] ${event}`, details, ...error)
}
