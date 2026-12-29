import type { Page } from '@playwright/test'

/** The address of Core in the menu build. Nothing listens there. */
export const api = 'https://core.example.test'

export interface Reply { readonly status: number; readonly body?: unknown }

/** Answers the account requests of the page, such as `me` or `login`. Anything else gets 401, like a player who is not signed in. */
export async function answerAsCore(page: Page, replies: Record<string, Reply | (() => Reply | Promise<Reply>)> = {}) {
  const asked: string[] = []
  await page.route(api + '/**', async route => {
    const request = route.request()
    const name = new URL(request.url()).pathname.replace('/api/v1/auth/', '')
    asked.push(`${request.method()} ${name}`)
    const reply = replies[name] ?? { status: 401, body: {} }
    const { status, body } = typeof reply === 'function' ? await reply() : reply
    await route.fulfill({ status, contentType: 'application/json', body: body === undefined ? '' : JSON.stringify(body),
      headers: { 'access-control-allow-origin': new URL(page.url()).origin, 'access-control-allow-credentials': 'true' } })
  })
  return asked
}
