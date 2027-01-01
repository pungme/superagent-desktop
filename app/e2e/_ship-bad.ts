import { expect } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { begin, type Plan } from './_app-start'
import { inApp, shoot, toolsOf } from './_user-apps'
import { pressAsk } from './stand-in'

/** Made-up servers on this Mac and a Ship check under way in the hidden test copy, for the specs of what it may never do. */
export const SHOTS = process.env.SHIP_SHOTS
export const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
export type Reply = { s?: number; h?: Record<string, string>; b?: string } | null
export const html = (b: string): { b: string } => ({ b: `<!doctype html><title>t</title><body>${b}</body>` })
export type Site = { s: Server; url: string; log: string[]; frames: string[]; sent: () => string[] }
export async function serve(f: (path: string, method: string, nth: number) => Reply): Promise<Site> {
  const log: string[] = []
  const frames: string[] = []
  const s = createServer((q, a) => {
    log.push(`${q.method} ${q.url}`)
    const r = f(q.url!, q.method!, log.filter((x) => x === `${q.method} ${q.url}`).length)
    if (!r) return
    a.writeHead(r.s ?? 200, { 'content-type': 'text/html', ...r.h })
    a.end(r.b ?? '')
  })
  s.on('upgrade', (q, sock) => {
    log.push(`SOCKET ${q.url}`)
    const spoken = q.headers['sec-websocket-protocol']
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${spoken ? `Sec-WebSocket-Protocol: ${spoken}\r\n` : ''}Sec-WebSocket-Accept: ${createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`)
    // What it is told, word for word.
    sock.on('data', (d: Buffer) => {
      const n = d[1] & 127
      if ((d[0] & 15) !== 1 || n > 125) return
      const k = d.subarray(2, 6)
      frames.push(Buffer.from(d.subarray(6, 6 + n).map((b, i) => b ^ k[i % 4])).toString())
    })
    sock.on('error', () => undefined)
  })
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  return { s, log, frames, url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, sent: () => log.filter((x) => !x.startsWith('GET')) }
}
export const plain = (u: string): Reply => (u === '/favicon.ico' ? { s: 404 } : html(`<h1>Page ${u}</h1>`))

type T = Awaited<ReturnType<typeof begin>>
export interface Check extends T {
  use: (n: string, a: object) => Promise<string>
  check: string
  kept: (l: string) => Record<string, unknown>[]
  asks: () => Promise<string[]>
  answer: (yes: boolean) => Promise<void>
  text: () => Promise<string>
  snap: (name: string) => Promise<void>
  /** The agent's turn is over. */
  over: () => void
  /** The project's folder, for a check of one. */
  dir: string
  /** Runs in main with the check's own page. */
  inPage: (js: string) => Promise<unknown>
}
export async function checking(sites: Site[], words: string | null, body: (t: Check) => Promise<void>, theme?: 'light' | 'dark', more: Plan[] = [], dev = 'node server.mjs', say = 'x'): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'ship-bad-'))
  const done = join(root, 'done')
  const dir = join(root, 'corner-shop')
  if (words === null) {
    mkdirSync(dir)
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'corner-shop', scripts: { dev } }))
  }
  const t = await begin('ship-check', [{ when: words === null ? 'Check this project' : 'Check this app', until: done, say }, ...more], undefined, { theme, ...(words === null ? { project: dir } : {}) })
  // The app answers a page's questions itself; Playwright leaves them alone.
  t.run.app.context().on('dialog', () => undefined)
  try {
    const use = await toolsOf(t.r, t.run, t.id)
    await t.page.evaluate(() => {
      const g = window as unknown as { __asks: { id: string; preview: string; toolName: string }[] }
      g.__asks = []
      window.cove.onGuardrailAsk((a) => void g.__asks.push(a as never))
    })
    const began = await t.page.evaluate(([id, u]) => window.cove.userApps.start(id as string, u as never), [t.id, words === null ? { paths: [dir] } : { words }] as const)
    expect(began).toEqual({ ok: true })
    const kept = (l: string): Record<string, unknown>[] => {
      try {
        return JSON.parse(JSON.parse(readFileSync(join(t.r.data, 'apps', t.id, 'data.json'), 'utf8'))[`d:${l}`] ?? '[]')
      } catch {
        return []
      }
    }
    // Three runs in a hundred once never got here (fourth review), and nobody knew why: it says so now.
    let last = ''
    t.run.app.process().stderr!.on('data', (d) => (last = (last + String(d)).slice(-1500)))
    for (const from = Date.now(); kept('checks').length !== 1; await wait(100)) {
      if (Date.now() - from < 45_000) continue
      const main = await t.run.app.evaluate(({ BrowserWindow, webContents }) => [BrowserWindow.getAllWindows().map((w) => [w.isVisible(), w.contentView.children.length]), webContents.getAllWebContents().map((w) => [w.getURL().slice(0, 60), w.isLoading(), w.isCrashed()])])
      throw new Error(`the check never came: ${JSON.stringify({ main, page: await inApp(t.run.app, t.id, '[document.readyState, arriving, more, full, keys, taken().length]'), window: (await t.page.evaluate(() => document.body.innerText)).slice(-400), last })}`)
    }
    await body({
      ...t,
      use,
      kept,
      dir,
      over: () => writeFileSync(done, ''),
      text: async () => String(await inApp(t.run.app, t.id, 'document.body.innerText')),
      snap: async (name) => {
        if (!SHOTS) return
        mkdirSync(SHOTS, { recursive: true })
        await wait(600)
        await shoot(t.run.app, t.page, t.id, join(SHOTS, `${name}-${theme ?? 'light'}.png`))
      },
      check: String(kept('checks')[0].id),
      asks: () => t.page.evaluate(() => (window as unknown as { __asks: { preview: string }[] }).__asks.map((a) => a.preview)),
      answer: async (yes) => {
        const b = t.page.locator(yes ? '.perm-allow' : '.perm-deny').filter({ visible: true }).first()
        await expect(b).toBeVisible({ timeout: 20_000 })
        await pressAsk(b)
      },
      inPage: (js) =>
        t.run.app.evaluate(async ({ webContents }, [u, js]) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(u))!.executeJavaScript(js), [sites[0].url, js])
    })
  } finally {
    writeFileSync(done, '')
    await Promise.race([t.close().catch(() => undefined), wait(15_000)])
    for (const s of sites) {
      s.s.closeAllConnections()
      s.s.close()
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}
