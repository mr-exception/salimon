import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'
import { defineConfig } from 'vite'
import type { SiteSelection } from '../src/worldView/navigation.ts'
import { LandingAuthority } from './landing-preview/authority.ts'

async function body(request: IncomingMessage) {
  let text = ''
  for await (const chunk of request) {
    text += String(chunk)
    if (text.length > 4096) throw new RangeError('Fixture request too large')
  }
  return JSON.parse(text) as { site?: SiteSelection; approved?: boolean }
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify(value))
}

export default defineConfig({
  publicDir: false,
  plugins: [{
    name: 'isolated-landing-authority',
    configurePreviewServer(server) {
      const sessions = new Map<string, { authority: LandingAuthority; startedMs?: number }>()
      const route = async (request: IncomingMessage, response: ServerResponse) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (request.method === 'POST' && url.pathname === '/__landing/session') {
          if (sessions.size >= 32) return json(response, 503, { error: 'Fixture capacity' })
          const id = randomUUID()
          const authority = new LandingAuthority()
          sessions.set(id, { authority })
          return json(response, 201, { id, state: authority.snapshot() })
        }
        const session = sessions.get(url.searchParams.get('fixture') ?? '')
        if (!session) return json(response, 404, { error: 'Unknown fixture' })
        let state = session.authority.snapshot()
        if (session.startedMs !== undefined) {
          const target = Math.min(1401, Math.floor((performance.now() - session.startedMs) * 60 / 1000))
          while (state.tick < target && state.phase !== 'landed' && state.phase !== 'failed') state = session.authority.tick()
        }
        if (request.method === 'GET' && url.pathname === '/__landing/state') return json(response, 200, state)
        if (request.method !== 'POST') return json(response, 404, { error: 'Unknown fixture operation' })
        if (url.pathname === '/__landing/cancel') {
          session.authority.cancel()
          return json(response, 200, session.authority.snapshot())
        }
        const payload = await body(request)
        if (!payload.site) return json(response, 400, { error: 'Site required' })
        if (url.pathname === '/__landing/forecast') return json(response, 200, session.authority.forecast(payload.site))
        if (url.pathname === '/__landing/approve') {
          const forecast = session.authority.approve(payload.site, payload.approved === true)
          if (forecast.kind === 'ready') session.startedMs = performance.now()
          return json(response, 200, { forecast, state: session.authority.snapshot() })
        }
        return json(response, 404, { error: 'Unknown fixture operation' })
      }
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith('/__landing/')) return next()
        void route(request, response).catch(() => json(response, 400, { error: 'Invalid fixture request' }))
      })
    },
  }],
  build: { outDir: '/tmp/salimon-landing-build', rollupOptions: { input: 'tests/landing-preview.html' } },
})
