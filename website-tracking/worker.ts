// Only six aggregate counters are stored: no IPs, cookies, user IDs or referrers.
type Counts = { since: string; clicks: Record<string, number> }
interface Storage {
  get<T>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  transaction<T>(callback: (storage: Storage) => Promise<T>): Promise<T>
}
interface Env {
  COUNTS: { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } }
}
const origins = new Set(['https://superagent.computer', 'https://www.superagent.computer'])
export const keys = ['mac:nav', 'mac:hero', 'mac:footer', 'windows:nav', 'windows:hero', 'windows:footer']
export function emptyCounts(): Counts {
  return { since: new Date().toISOString(), clicks: Object.fromEntries(keys.map(key => [key, 0])) }
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname
    if (path === '/click') {
      if (request.method !== 'POST') return new Response('method not allowed', { status: 405 })
      const origin = request.headers.get('Origin') || ''
      if (!origins.has(origin)) return new Response('forbidden', { status: 403 })
      // Bound body reads even when Content-Length is missing or dishonest.
      const reader = request.body?.getReader()
      if (!reader) return new Response('missing body', { status: 400 })
      let body = '', bytes = 0
      const decoder = new TextDecoder()
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > 128) { await reader.cancel(); return new Response('too large', { status: 413 }) }
        body += decoder.decode(value, { stream: true })
      }
      body += decoder.decode()
      let key: string
      try {
        const event = JSON.parse(body)
        key = `${event.platform}:${event.placement}`
        if (!keys.includes(key)) throw new Error('invalid event')
      } catch { return new Response('invalid event', { status: 400 }) }
      await env.COUNTS.get(env.COUNTS.idFromName('website')).fetch(new Request(`https://counts/${key}`, { method: 'POST' }))
      return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' } })
    }
    if ((path === '/' || path === '/counts.json') && request.method === 'GET') {
      const response = await env.COUNTS.get(env.COUNTS.idFromName('website')).fetch(new Request('https://counts/'))
      const data = await response.json() as Counts
      const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
      if (path === '/counts.json') return Response.json(data, { headers })
      const rows = keys.map(key => `<tr><td>${key.replace(':', '</td><td>')}</td><td>${data.clicks[key] || 0}</td></tr>`).join('')
      return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Website download clicks</title><style>:root{color-scheme:light dark}body{font:18px system-ui;max-width:760px;margin:60px auto;padding:24px}td,th{text-align:left;padding:12px 30px 12px 0}p{line-height:1.6}</style><h1>Website download clicks</h1><p>Total: <strong>${Object.values(data.clicks).reduce((a,b)=>a+b,0)}</strong> · Since ${data.since.slice(0,10)} (UTC)</p><table><tr><th>Platform</th><th>Placement</th><th>Clicks</th></tr>${rows}</table><p>Clicks, not completed downloads or unique installs. Repeat clicks count; blockers can hide clicks and bots can inflate them. Updater requests and direct GitHub downloads do not send these events.</p><p>Refresh for current counts. <a href="/counts.json">JSON export</a></p></html>`, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } })
    }
    return new Response('not found', { status: 404 })
  }
}
export class DownloadCounts {
  constructor(private ctx: { storage: Storage }) {}
  async fetch(request: Request): Promise<Response> {
    return this.ctx.storage.transaction(async storage => {
      const data = await storage.get<Counts>('counts') || emptyCounts()
      if (request.method === 'POST') {
        const key = new URL(request.url).pathname.slice(1)
        if (!keys.includes(key)) return new Response('invalid event', { status: 400 })
        data.clicks[key]++
      }
      await storage.put('counts', data)
      return Response.json(data)
    })
  }
}
