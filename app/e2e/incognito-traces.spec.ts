import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { traces } from './_traces'
import { NO_KEYCHAIN, NO_REOPEN } from './stand-in'

/**
 * What an incognito chat leaves on this Mac, searched for in every file of a test copy: while it is open, after
 * it is deleted, after a quit, and after a kill and the next start. An ordinary chat does the same things
 * beside it and must keep all of it. Made-up words, a local server, a stand-in agent that writes the files the
 * real one writes. COVE_APP_OUT runs an older build; TRACES_OUT=<path> writes what was found to
 * <path>-<test>.json, for TRACES.md. Each test has its own app, so `-g deleted`, `-g quit`, `-g killed`, `-g moved` can run side by side.
 */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const REPORT = process.env.TRACES_OUT

/** Every word here is said, opened or named in the incognito chat only. */
const SECRET = {
  site: 'zorvexquill',
  second: 'plimthorpe',
  dead: 'gravnockity',
  title: 'Wexlobrand',
  message: 'Tarnwhistle',
  reply: 'Oskerplume',
  draft: 'Blenvarick',
  later: 'Quorndapple',
  file: 'fenmoradic',
  icon: 'Icovantrel',
  held: 'Drovinqualt',
  locked: 'skelbrine',
  name: 'Yandrovel',
  password: 'Mirquathen',
  asks: 'hobblequint'
}
const words = Object.values(SECRET)
/** The same things, done in an ordinary chat: these stay. */
const PLAIN = { site: 'ordinarysite', message: 'Ordinarywords', draft: 'Ordinarydraft', later: 'Ordinarylater', title: 'Ordinarytitle' }

const CLAUDE = `#!${process.execPath}
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
const root = path.join(process.env.HOME, '.claude')
const at = args.indexOf('--resume')
// A second process of a chat gets a new id, as when a session could not be resumed.
const sid = crypto.randomUUID()
const put = (rel, text) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.appendFileSync(p, text) }
const keep = !args.includes('--no-session-persistence')
const log = (text) => {
  if (!keep) return
  put('projects/-tmp-proj/' + sid + '.jsonl', JSON.stringify({ text }) + '\\n')
}
if (!args.includes('stream-json')) {
  let all = ''
  process.stdin.on('data', (c) => (all += c)).on('end', () => { log(all + args.join(' ')); console.log('Garden plans'); process.exit(0) })
} else {
  const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + '\\n')
  out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', tools: [], resumed: at >= 0 })
  require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
    let m; try { m = JSON.parse(l) } catch { return }
    if (m.type !== 'user') return
    log(l)
    if (/${SECRET.message}/.test(l)) {
      put('file-history/' + sid + '/a@v1', '${SECRET.message}')
      put('todos/' + sid + '-agent-' + sid + '.json', '${SECRET.message}')
      put('debug/' + sid + '.txt', '${SECRET.message}')
      put('session-env/' + sid + '/env', '${SECRET.message}')
    }
    const text = /${SECRET.message}/.test(l) ? 'About ${SECRET.reply}: ok ![shot](' + process.env.SECRET_PIC + ')' : 'ok'
    out({ type: 'assistant', message: { id: 'a' + Date.now(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })
  })
}
`
/** A PNG with a word in a text chunk, 2 by 2. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg=='

let tmp: string
let site: Server
let port = 0
let app: ElectronApplication
let page: Page
const dir = (n: string): string => join(tmp, n)
const url = (host: string, path = '/'): string => `http://${host}.localhost:${port}${path}`
/** Asked of a copy, outside the folder that is searched: a reader of its own would change the files. */
function sql(q: string, db = 'cove.db'): string {
  const aside = mkdtempSync(join(tmpdir(), 'cove-look-'))
  try {
    for (const end of ['', '-wal']) if (existsSync(join(dir('data'), db + end))) copyFileSync(join(dir('data'), db + end), join(aside, db + end))
    return execFileSync('/usr/bin/sqlite3', [join(aside, db), q]).toString().trim()
  } finally {
    rmSync(aside, { recursive: true, force: true })
  }
}

const found: Record<string, Record<string, string[]>> = {}
function look(stage: string, forWords = words): Record<string, string[]> {
  const all = traces(tmp, forWords)
  // The picture the agent "made" is the project's own file, as is the stand-in itself.
  for (const f of Object.keys(all)) if (f === 'claude' || f.startsWith('proj/')) delete all[f]
  if (forWords === words) {
    found[stage] = all
    if (REPORT) writeFileSync(`${REPORT}-${test.info().title.split(/[ ,]/)[0]}.json`, JSON.stringify(found, null, 1))
  }
  return all
}
/** Pictures are made anew, so no word is in them: the ordinary chat had none, and none may be left. */
const pictures = (): string[] =>
  ['data/attachments', 'data/attachments/shown', 'tmp/superagent-pasted'].flatMap((d) =>
    existsSync(dir(d)) ? readdirSync(dir(d)).filter((n) => n !== 'shown').map((n) => `${d}/${n}: a picture`) : []
  )
const left = (stage: string): string[] => [
  ...Object.entries(look(stage)).map(([f, w]) => `${f}: ${w.join(', ')}`),
  ...pictures()
]

async function launch(first = false): Promise<void> {
  app = await electron.launch({
    args: [...NO_KEYCHAIN, join(APP_OUT, 'main', 'index.js'), ...NO_REOPEN],
    timeout: 60_000,
    env: {
      ...process.env,
      HOME: dir('home'),
      TMPDIR: dir('tmp'),
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: dir('data'),
      COVE_E2E_PROJECT: dir('proj'),
      COVE_E2E_CLAUDE_BIN: dir('claude'),
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      SECRET_PIC: join(dir('proj'), `${SECRET.file}.png`),
      NODE_ENV: 'production'
    }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // Only the first start needs these and the reload: a reload in the moment a draft loads can lose it, in any chat (older, not incognito's).
  if (first) {
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.stripApps.v1', '{"builtins":["browser"],"removed":[]}')
    })
    await page.reload()
  }
  await page.waitForSelector('.sidebar', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setContentSize(1500, 900)
    w.isFocused = () => true
  })
  page.setDefaultTimeout(10_000)
}

const js = (code: string): Promise<unknown> =>
  app.evaluate(async ({ BrowserWindow }, c) => {
    const views = BrowserWindow.getAllWindows()[0].contentView.children as Electron.WebContentsView[]
    const wc = views.filter((v) => v.webContents && v.getVisible() && /^(http|file)/.test(v.webContents.getURL())).at(-1)?.webContents
    return wc ? wc.executeJavaScript(c).catch((e) => 'ERR ' + e) : 'no page'
  }, code)

async function go(address: string, waits = true): Promise<void> {
  const bar = page.locator('.browser-address:visible')
  await bar.click()
  await bar.fill(address)
  await bar.press('Enter')
  if (waits) await expect.poll(() => js('location.href')).toBe(address)
  if (waits) await expect.poll(() => js('document.readyState')).toBe('complete')
}

const input = () => page.locator('textarea.easy-input:visible').first()

/** One chat's worth of everything: words, a picture, a saved prompt, a draft, pages, a zoom, a second tab. */
async function use(w: typeof SECRET | (typeof PLAIN & { second?: string; dead?: string }), secret: boolean, pageFirst = false): Promise<string> {
  const id = await page.evaluate(() => {
    const row = document.querySelector('.sidebar-chat-row.active, .sidebar-chat-row.on') as HTMLElement | null
    return row?.dataset.chatId ?? ''
  })
  const browse = async (): Promise<void> => {
    await page.click('.toolbar-btn[data-tab="browser"]:visible')
    await go(url(w.site))
    await page.locator('[title^="Zoom in"]:visible').click().catch(() => {})
    await page.waitForTimeout(300)
    if (secret) {
      await go(url(SECRET.dead, '/reset'), false)
      await page.waitForTimeout(800)
      // Signed in to with the address, then a site that asks: its question is left open.
      await go(url(SECRET.locked, '/locked').replace('://', `://${SECRET.name}:${SECRET.password}@`), false)
      await expect.poll(() => js('document.title')).toBe('Signed in')
      await go(url(SECRET.asks, '/locked'), false)
      await expect
        // Asked of the windows, never of the main process: that can stop it while it makes or closes a page, and to
        // read such a page's title there ends the app.
        .poll(async () => (await Promise.all(app.windows().map((w) => w.title().catch(() => '')))).includes('Browser sign-in'))
        .toBe(true)
      await go(`file://${join(dir('proj'), `${SECRET.file}.svg`)}`)
      await page.locator('.cbt-new:visible').click()
      await go(url(SECRET.second))
      // A program waits for a yes that never comes.
      await js("location.href = '/held.command'")
      await expect.poll(() => (existsSync(dir('data/browser-downloads')) ? readdirSync(dir('data/browser-downloads')).length : 0)).toBe(1)
    }
  }
  if (pageFirst) await browse()
  await input().fill(`${w.later} for later`)
  await input().press('Meta+s')
  await input().fill(`Tell me about ${w.message}`)
  if (secret)
    await input().evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'p.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, PNG)
  await page.waitForTimeout(500)
  await input().press('Enter')
  await expect(page.locator('.easy-scroll:visible').getByText(secret ? SECRET.reply : 'ok', { exact: false }).first()).toBeVisible({ timeout: 20_000 })
  await input().fill(`${w.draft} not sent`)
  if (!pageFirst) await browse()
  await page.waitForTimeout(1500)
  return id
}

test.beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'cove-traces-'))
  for (const d of ['data', 'proj', 'home/.claude', 'home/.codex', 'tmp']) mkdirSync(dir(d), { recursive: true })
  writeFileSync(join(dir('home'), '.claude', 'settings.json'), '{}')
  writeFileSync(join(dir('home'), '.claude.json'), '{}')
  writeFileSync(join(dir('proj'), 'README.md'), '# e2e\n')
  writeFileSync(join(dir('proj'), `${SECRET.file}.png`), Buffer.from(PNG, 'base64'))
  writeFileSync(join(dir('proj'), `${SECRET.file}.svg`), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>')
  writeFileSync(dir('claude'), CLAUDE)
  chmodSync(dir('claude'), 0o755)
  site = createServer((q, r) => {
    if (q.url === '/reset') return q.socket.destroy()
    if (q.url === '/locked') {
      const right = q.headers.authorization === 'Basic ' + Buffer.from(`${SECRET.name}:${SECRET.password}`).toString('base64')
      r.writeHead(right ? 200 : 401, { 'content-type': 'text/html', 'www-authenticate': 'Basic realm="x"' })
      return r.end(`<title>${right ? 'Signed in' : 'No'}</title>${SECRET.locked}`)
    }
    if (q.url === '/held.command') {
      r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="held.command"` })
      return r.end(SECRET.held.repeat(20_000))
    }
    const host = (q.headers.host ?? '').split('.')[0]
    if (q.url === '/icon.png') {
      r.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=9999' })
      return r.end(Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.from(host === SECRET.site ? SECRET.icon : host)]))
    }
    r.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'max-age=9999', 'set-cookie': `seen=${host}; Path=/; Max-Age=99999` })
    r.end(`<!doctype html><title>${host} home</title><link rel="icon" href="/icon.png"><h1>${host}</h1>
<script>localStorage.setItem('k', '${host}'); sessionStorage.setItem('k', '${host}'); indexedDB.open('${host}')</script>`)
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  port = (site.address() as AddressInfo).port
  await launch(true)
})
test.afterEach(async () => {
  await app?.close().catch(() => {})
  site.close()
  if (process.env.TRACES_KEEP) console.log('kept', tmp)
  else rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

/** The ordinary chat's things are all where they were, whatever was cleaned. */
function plainKept(chat: string, killed = false): void {
  expect(sql(`SELECT title FROM chats WHERE id = '${chat}'`)).toBe(PLAIN.title)
  expect(sql(`SELECT text FROM drafts WHERE chatId = '${chat}'`)).toContain(PLAIN.draft)
  expect(sql(`SELECT group_concat(data) FROM transcript_items WHERE chatId = '${chat}'`, 'transcripts.sqlite')).toContain(PLAIN.message)
  expect(sql(`SELECT group_concat(data) FROM chat_events WHERE chatId = '${chat}'`)).toContain(PLAIN.message)
  expect(sql('SELECT group_concat(url) FROM history')).toContain(PLAIN.site)
  expect(sql(`SELECT group_concat(value) FROM kv WHERE key LIKE '%${chat}%'`)).toContain(PLAIN.site)
  expect(sql(`SELECT group_concat(value) FROM kv WHERE key LIKE '%${chat}%'`)).toContain(PLAIN.later)
  expect(sql(`SELECT value FROM kv WHERE key LIKE 'browserTabs:%${chat}'`), 'its own page, not the other chat’s').toContain(PLAIN.site)
  const kept = Object.keys(traces(join(dir('data'), 'Partitions', 'browser'), [PLAIN.site]))
  // Chromium writes cookies half a minute late: a kill loses the newest, in any chat.
  for (const f of killed ? ['Local Storage'] : ['Cookies', 'Local Storage']) expect(kept.some((k) => k.startsWith(f)), `the ordinary chat’s ${f}`).toBe(true)
  const log = traces(join(dir('home'), '.claude', 'projects'), [PLAIN.message])
  expect(Object.keys(log).length, 'the ordinary chat’s own agent log').toBeGreaterThan(0)
}

/** Its words are in memory only: not in the two stores, not even while it is open or right after a kill. */
function notInStores(stage: string): void {
  const seen = Object.keys(look(stage)).filter((f) => /^data\/(cove\.db|transcripts\.sqlite)/.test(f))
  expect(seen, stage).toEqual([])
}

async function ordinaryChat(): Promise<string> {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:new-chat')))
  await expect(page.locator('.sidebar-chat-row')).toHaveCount(1)
  await use(PLAIN, false)
  const id = sql('SELECT id FROM chats WHERE COALESCE(incognito,0) = 0 ORDER BY updatedAt DESC LIMIT 1')
  await page.evaluate(([c, t]) => window.cove.chatUpdate(c, { title: t }), [id, PLAIN.title] as const)
  return id
}
/** `moved`: into the project before anything is said, and a page is open when its agent starts. */
async function incognitoChat(moved = false): Promise<string> {
  await page.getByTestId('new-incognito-chat').click()
  await expect(page.locator('.sidebar-chat-row.incognito')).toHaveCount(1)
  if (moved) {
    const chatId = sql('SELECT id FROM chats WHERE incognito = 1')
    const workspaceId = sql(`SELECT id FROM workspaces WHERE path = '${dir('proj')}'`)
    await app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0].webContents.send('chat:move-request', to), { chatId, workspaceId })
    await expect.poll(() => sql('SELECT workspaceId FROM chats WHERE incognito = 1')).toBe(workspaceId)
    await expect(page.getByTestId('incognito-notice')).toBeVisible()
  }
  await use(SECRET, true, moved)
  // Its agent did get a start prompt as a file: the search below looks inside it.
  if (moved) expect(readdirSync(dir('tmp/superagent-prompts')).length).toBeGreaterThan(0)
  const id = sql('SELECT id FROM chats WHERE incognito = 1')
  await page.evaluate(([c, t]) => window.cove.chatUpdate(c, { title: t }), [id, SECRET.title] as const)
  await page.waitForTimeout(500)
  return id
}

test('deleted, then quit: nothing of an incognito chat is left, all of an ordinary one is', async () => {
  test.setTimeout(240_000)
  const plain = await ordinaryChat()
  await incognitoChat()
  notInStores('open')
  await page.getByTestId('incognito-notice').getByRole('button', { name: 'Delete now' }).click()
  await expect(page.locator('.sidebar-chat-row.incognito')).toHaveCount(0)
  await page.waitForTimeout(2500)
  const deleted = left('deleted')
  await app.close()
  const quit = left('deleted, then quit')
  plainKept(plain)
  await launch()
  await page.waitForTimeout(2500)
  const next = left('deleted, quit, next start')
  plainKept(plain)
  expect.soft(deleted, 'deleted').toEqual([])
  expect.soft(quit, 'then quit').toEqual([])
  expect.soft(next, 'next start').toEqual([])
})

test('quit with it open: nothing is left', async () => {
  test.setTimeout(240_000)
  const plain = await ordinaryChat()
  await incognitoChat()
  await app.close()
  const quit = left('quit while open')
  plainKept(plain)
  expect.soft(quit).toEqual([])
})

test('killed with it open: the next start cleans up, and only that chat', async () => {
  test.setTimeout(240_000)
  const plain = await ordinaryChat()
  await incognitoChat()
  const gone = new Promise((r) => app.process().once('exit', r))
  app.process().kill('SIGKILL')
  await gone
  notInStores('killed while open')
  await launch()
  await page.waitForTimeout(4000)
  const next = left('killed, next start')
  plainKept(plain, true)
  await app.close()
  const quit = left('killed, next start, quit')
  plainKept(plain, true)
  expect.soft(next, 'next start').toEqual([])
  expect.soft(quit, 'and quit').toEqual([])
})

test('moved into a project, page first: its agent’s start prompt names no page', async () => {
  test.setTimeout(240_000)
  const plain = await ordinaryChat()
  await incognitoChat(true)
  notInStores('moved, open')
  const open = Object.keys(look('moved, open')).filter((f) => f.startsWith('tmp/superagent-prompts'))
  await app.close()
  const quit = left('moved, quit')
  plainKept(plain)
  await launch()
  await page.waitForTimeout(2500)
  const next = left('moved, quit, next start')
  plainKept(plain)
  expect.soft(open, 'open').toEqual([])
  expect.soft(quit, 'quit').toEqual([])
  expect.soft(next, 'next start').toEqual([])
})
