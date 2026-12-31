import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NO_KEYCHAIN } from './stand-in'

/**
 * The browser of an incognito chat: signed out, whatever the ordinary browser is signed in to; signed in only
 * for as long as the chat is there; and nothing it does reaches the ordinary browser's sign-ins. Pop-ups, a
 * second tab and the phone-size twin are in the same profile. Local pages only.
 */
let app: ElectronApplication
let page: Page
let site: Server
let base = ''
const tmp = mkdtempSync(join(tmpdir(), 'cove-incog-browser-'))
const HOME_WS = '__desktop_chat__'

test.beforeAll(async () => {
  site = createServer((q, r) => {
    const who = /who=([^;]+)/.exec(q.headers.cookie ?? '')?.[1]
    const m = /^\/login\/(\w+)/.exec(q.url ?? '')
    if (m) return r.writeHead(302, { location: '/', 'set-cookie': `who=${m[1]}; Path=/; HttpOnly; Max-Age=9999` }).end()
    r.writeHead(200, { 'content-type': 'text/html' })
    r.end(`<!doctype html><title>shop</title><p id="who">${who ?? 'signed out'}</p>
<button id="pop" onclick="open('/popup','p','width=300,height=300')">pop</button>`)
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  for (const d of ['data', 'proj', 'home/.claude']) mkdirSync(join(tmp, d), { recursive: true })
  writeFileSync(join(tmp, 'claude'), '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.314 (Claude Code)"\nexit 0\n')
  chmodSync(join(tmp, 'claude'), 0o755)
  app = await electron.launch({
    args: [...NO_KEYCHAIN, join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'index.js')],
    env: {
      ...process.env,
      HOME: join(tmp, 'home'),
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: join(tmp, 'data'),
      COVE_E2E_PROJECT: join(tmp, 'proj'),
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      NODE_ENV: 'production'
    }
  })
  page = await app.firstWindow()
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
})
test.afterAll(async () => {
  await app?.close().catch(() => {})
  site.close()
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

/** Opens `path` in a pane made as the window makes it, asking for the ordinary profile, and reads who is signed in. */
async function who(pane: string, path = '/'): Promise<string> {
  await page.evaluate(([id]) => window.cove.browserCreate(id, 'persist:browser'), [pane])
  await page.evaluate(([id, u]) => window.cove.browserNavigate(id, u), [pane, base + path])
  let text = ''
  await expect
    .poll(async () => (text = await read(pane)), { timeout: 10_000 })
    .not.toBe('')
  return text
}
const chats = async (): Promise<{ id: string; incognito?: number }[]> =>
  page.evaluate((ws) => window.cove.chatList(ws), HOME_WS) as never
/** The page's words, once it has loaded what was asked for. The pane's url says which view is its. */
const read = (pane: string): Promise<string> =>
  app.evaluate(
    async ({ webContents }, [b, p]) => {
      const kept = ((globalThis as { __pane?: Record<string, number> }).__pane ??= {})
      const all = webContents.getAllWebContents().filter((w) => w.getURL().startsWith(b) && !w.isLoading())
      const mine = all.find((w) => (kept[p] ? w.id === kept[p] : !Object.values(kept).includes(w.id)))
      if (!mine) return ''
      kept[p] = mine.id
      return (await mine.executeJavaScript("document.querySelector('#who')?.textContent ?? ''")) as string
    },
    [base, pane] as const
  )

test('it starts signed out, keeps its own sign-in, and the ordinary one is untouched', async () => {
  const plain = `${HOME_WS}::${await page.evaluate((ws) => window.cove.chatCreate(ws), HOME_WS)}`
  const secretId = await page.evaluate((ws) => window.cove.chatCreate(ws, undefined, true), HOME_WS)
  const secret = `${HOME_WS}::${secretId}`
  expect((await chats()).length).toBeGreaterThan(1)

  expect(await who(plain, '/login/ann')).toBe('ann')
  expect(await who(secret)).toBe('signed out')
  await page.evaluate(([id, u]) => window.cove.browserNavigate(id, u), [secret, `${base}/login/bob`])
  await expect.poll(() => read(secret)).toBe('bob')
  // Its second tab is the same browser.
  expect(await who(`${secret}::t2`)).toBe('bob')
  // So is a pop-up, as for "sign in with …".
  await app.evaluate(async ({ webContents }, p) => {
    const id = (globalThis as { __pane?: Record<string, number> }).__pane![p]
    await webContents.fromId(id)!.executeJavaScript("document.querySelector('#pop').click()", true)
  }, secret)
  await expect
    .poll(() =>
      app.evaluate(async ({ webContents }) => {
        const w = webContents.getAllWebContents().find((x) => x.getURL().endsWith('/popup') && !x.isLoading())
        return w ? await w.executeJavaScript("document.querySelector('#who').textContent") : ''
      })
    )
    .toBe('bob')
  // And the phone-size page beside it.
  const pages = (): Promise<number> =>
    app.evaluate(({ webContents }, u) => webContents.getAllWebContents().filter((w) => w.getURL().startsWith(u) && !w.isLoading() && !w.session.storagePath).length, base)
  const without = await pages()
  await page.evaluate((id) => window.cove.browserTwinBounds(id, { x: 0, y: 0, width: 200, height: 400 }, 1), secret)
  await expect.poll(pages).toBe(without + 1)
  await page.evaluate((id) => window.cove.browserTwinBounds(id, null, 1), secret)
  await expect.poll(pages).toBe(without)
  // The ordinary browser never noticed.
  await page.evaluate(([id, u]) => window.cove.browserNavigate(id, u), [plain, `${base}/again`])
  await expect.poll(() => read(plain)).toBe('ann')

  // Every page of it is in memory only.
  const profiles = await app.evaluate(({ webContents }, b) =>
    webContents.getAllWebContents().filter((w) => w.getURL().startsWith(b)).map((w) => w.session.storagePath ?? 'memory'), base)
  expect(profiles.filter((p) => p === 'memory').length).toBe(3)
  expect(profiles.filter((p) => p.endsWith('browser')).length).toBe(1)

  // Deleted: the pages close and the profile is empty at once, not only at quit.
  await page.evaluate((id) => window.cove.chatDelete(id), secretId)
  const jar = (name: string): Promise<number> =>
    app.evaluate(async ({ session }, n) => (await session.fromPartition(n).cookies.get({})).length, name)
  await expect.poll(() => jar(`incognito-${secretId}`)).toBe(0)
  await expect
    .poll(() => app.evaluate(({ webContents }, b) => webContents.getAllWebContents().filter((w) => w.getURL().startsWith(b)).length, base))
    .toBe(1)
  expect(await jar('persist:browser')).toBe(1)
})

test('another incognito chat does not see the first one’s sign-in', async () => {
  const [a, b] = await page.evaluate(
    async (ws) => [await window.cove.chatCreate(ws, undefined, true), await window.cove.chatCreate(ws, undefined, true)],
    HOME_WS
  )
  expect(await who(`${HOME_WS}::${a}`, '/login/cat')).toBe('cat')
  expect(await who(`${HOME_WS}::${b}`)).toBe('signed out')
})

test('in a project too, it cannot be put on the person’s own browser', async () => {
  const ws = await page.evaluate(async (home) => {
    const all = (await window.cove.storeTree()).flatMap((g) => g.workspaces)
    return all.find((w) => w.id !== home)!.id
  }, HOME_WS)
  // Started among the chats, then moved into the project.
  const id = await page.evaluate((w) => window.cove.chatCreate(w, undefined, true), HOME_WS)
  await page.evaluate(([c, w]) => window.cove.chatMoveToWorkspace(c, w), [id, ws])
  const scope = `${ws}::${id}`
  const said = await page.evaluate((s) => window.cove.browsersSet(s, 'brave'), scope)
  expect(said).toEqual({ ok: false, error: 'An incognito chat only uses its own browser, inside Superagent.' })
  expect(await page.evaluate((s) => window.cove.browsersGet(s), scope)).toBe('builtin')
  expect(await who(scope)).toBe('signed out')
})
