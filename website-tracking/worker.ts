// Only six aggregate counters are stored: no IPs, cookies, user IDs or referrers.
type Counts = { since: string; clicks: Record<string, number> }
interface Storage {
  get<T>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  transaction<T>(callback: (storage: Storage) => Promise<T>): Promise<T>
}
interface Env {
  /** The owner's password: a Worker secret, never in this repo. Missing or empty = nobody gets in. */
  COUNTS_PASSWORD?: string
  SIGN_INS: { limit(options: { key: string }): Promise<{ success: boolean }> }
  COUNTS: { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } }
}
const origins = new Set(['https://superagent.computer', 'https://www.superagent.computer'])
export const keys = ['mac:nav', 'mac:hero', 'mac:footer', 'windows:nav', 'windows:hero', 'windows:footer']
export function emptyCounts(): Counts {
  return { since: new Date().toISOString(), clicks: Object.fromEntries(keys.map(key => [key, 0])) }
}
const PRIVATE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
function refuse(status: number, text: string, extra: Record<string, string> = {}): Response {
  return new Response(text, { status, headers: { ...PRIVATE, 'Content-Type': 'text/plain; charset=utf-8', ...extra } })
}
const OWNER = 'pungme'
/** The user name (capitals do not matter) and password of a Basic sign-in as "name:password", or null when there is none. */
function givenSignIn(request: Request): string | null {
  const match = /^Basic +([A-Za-z0-9+/=]+)$/i.exec(request.headers.get('Authorization') || '')
  if (!match) return null
  try {
    const pair = new TextDecoder().decode(Uint8Array.from(atob(match[1]!), c => c.charCodeAt(0)))
    const colon = pair.indexOf(':')
    return colon < 0 ? null : pair.slice(0, colon).toLowerCase() + pair.slice(colon)
  } catch { return null }
}
/** Constant time: always compares two 32-byte digests in full, whatever the lengths. */
async function same(a: string, b: string): Promise<boolean> {
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  const [x, y] = await Promise.all([digest(a), digest(b)])
  let difference = 0
  for (let i = 0; i < x.length; i++) difference |= x[i]! ^ y[i]!
  return difference === 0
}
/** One guesser: an IPv4 address, or the /64 network an IPv6 address belongs to. */
export function guesser(ip: string): string {
  if (!ip.includes(':')) return ip
  const [head = '', tail] = ip.split('::')
  const left = head ? head.split(':') : [], right = tail ? tail.split(':') : []
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':')
}
/** Null when the owner is signed in, otherwise the refusal. Never carries totals. */
async function gate(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url)
  // Never ask for the password over plain HTTP (127.0.0.1 is the local test runtime).
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') {
    url.protocol = 'https:'
    return refuse(308, 'use https', { Location: url.href })
  }
  if (!env.COUNTS_PASSWORD?.trim()) return refuse(503, 'sign-in is not set up')
  const ask = { 'WWW-Authenticate': 'Basic realm="Website download clicks", charset="UTF-8"' }
  const given = givenSignIn(request)
  if (given === null) return refuse(401, 'sign-in needed', ask)
  // Every try counts, right or wrong, so guessing on does not help once the limit is reached.
  const { success } = await env.SIGN_INS.limit({ key: guesser(request.headers.get('CF-Connecting-IP') || 'unknown') })
  if (!success) return refuse(429, 'too many tries, wait a minute', { 'Retry-After': '60' })
  return await same(given, `${OWNER}:${env.COUNTS_PASSWORD}`) ? null : refuse(401, 'sign-in needed', ask)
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
    // Everything but the click route is the owner's alone.
    const refusal = await gate(request, env)
    if (refusal) return refusal
    if ((path === '/' || path === '/counts.json') && request.method === 'GET') {
      const response = await env.COUNTS.get(env.COUNTS.idFromName('website')).fetch(new Request('https://counts/'))
      const data = await response.json() as Counts
      if (path === '/counts.json') return Response.json(data, { headers: PRIVATE })
      const rows = keys.map(key => `<tr><td>${key.replace(':', '</td><td>')}</td><td>${data.clicks[key] || 0}</td></tr>`).join('')
      return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Website download clicks</title><style>:root{color-scheme:light dark}body{font:18px system-ui;max-width:760px;margin:60px auto;padding:24px}td,th{text-align:left;padding:12px 30px 12px 0}p{line-height:1.6}</style><h1>Website download clicks</h1><p>Total: <strong>${Object.values(data.clicks).reduce((a,b)=>a+b,0)}</strong> · Since ${data.since.slice(0,10)} (UTC)</p><table><tr><th>Platform</th><th>Placement</th><th>Clicks</th></tr>${rows}</table><p>Clicks, not completed downloads or unique installs. Repeat clicks count; blockers can hide clicks and bots can inflate them. Updater requests and direct GitHub downloads do not send these events.</p><p>Refresh for current counts. <a href="/counts.json">JSON export</a></p></html>`, { headers: { ...PRIVATE, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } })
    }
    return refuse(404, 'not found')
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
