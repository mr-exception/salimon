import { expect, test } from '@playwright/test'
import { live, join } from './online-world/players.ts'

test('the enforced policy lets a player into the world and blocks foreign code, connections and frames', async ({ browser, page, baseURL }) => {
  const player = await join(browser, 'Guarded', { width: 1280, height: 800 })
  const violations: string[] = []
  player.page.on('console', message => { if (message.text().includes('Content Security Policy')) violations.push(message.text()) })
  await player.page.reload()
  await player.page.getByRole('button', { name: 'Enter the world' }).click()
  await live(player)
  expect(violations).toEqual([])

  const response = await page.goto('/')
  expect(response!.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
  let foreign = 0
  await page.route('https://evil.example.test/**', route => { foreign++; return route.fulfill({ contentType: 'application/javascript', body: 'window.breached = true' }) })
  const blocked = await page.evaluate(async () => {
    const seen: string[] = []
    document.addEventListener('securitypolicyviolation', event => seen.push(event.effectiveDirective))
    const inline = document.createElement('script')
    inline.textContent = 'window.breached = true'
    const remote = document.createElement('script')
    remote.src = 'https://evil.example.test/x.js'
    const frame = document.createElement('iframe')
    frame.src = 'https://evil.example.test/frame'
    const button = document.createElement('div')
    button.setAttribute('onclick', 'window.breached = true')
    document.body.append(inline, remote, frame, button)
    button.click()
    await fetch('https://evil.example.test/data').catch(() => undefined)
    // The browser lets the test itself use `eval`, but not what runs after it.
    setTimeout(() => { (0, eval)('window.breached = true') })
    await new Promise(resolve => setTimeout(resolve, 300))
    return { seen, breached: 'breached' in window }
  })
  expect(blocked.breached).toBe(false)
  for (const directive of ['script-src-elem', 'script-src-attr', 'script-src', 'frame-src', 'connect-src']) expect(blocked.seen).toContain(directive)
  expect(foreign).toBe(0)

  // Another site cannot show the client in a frame.
  await page.route('https://outside.example.test/', route => route.fulfill({ contentType: 'text/html', body: `<iframe src="${baseURL}/"></iframe>` }))
  await page.goto('https://outside.example.test/')
  await page.waitForTimeout(500)
  await expect(page.frameLocator('iframe').locator('#root')).toHaveCount(0)
})
