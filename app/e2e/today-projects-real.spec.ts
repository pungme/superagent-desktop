import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Today says which project each row is from: its icon and name on agent rows, finished and working
 * chats, permission asks, to-dos and the follow-ups due (grouped by project).
 *
 * On a COPY of the real stores (COVE_PERF_DATA, cloned again per run). Every project and chat is
 * pointed at an empty temp folder and keeps its real icon from the copy's own icon cache, so no
 * real folder is touched; claude is a stand-in, codex and agy are off, HOME is empty.
 * TODAY_SHOTS=<folder> saves light and dark at 1440 and 900 px (TODAY_TAG names them, COVE_APP_OUT
 * runs another build). LONG_PROJECT gets a very long name, BARE_PROJECT loses its icon.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TODAY_SHOTS
const TAG = process.env.TODAY_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => console.log(JSON.stringify({ session_id: 's-w', parent_tool_use_id: null, ...o }))
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.type !== 'user') continue
    if (!JSON.stringify(m.message.content).includes('PERMIT')) continue
    const wait = setInterval(async () => {
      let url, chats
      try { url = fs.readFileSync(process.env.MCP_URL_FILE, 'utf8'); chats = fs.readFileSync(process.env.CHAT_FILE, 'utf8').split('\\n') } catch { return }
      clearInterval(wait)
      for (const chat of chats) void fetch(url + '?' + chat, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'permission_prompt', arguments: { tool_name: 'Bash', input: { command: 'git push origin release/2027-01-importer-rewrite --force-with-lease --follow-tags --set-upstream --push-option=ci.variable=RELEASE_NOTES=full --verbose --progress --atomic' } } } }) })
    }, 300)
  }
})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and TODAY_SHOTS')

/** Changes to the clone only, before the app opens it. */
function prepare(db: string, projects: string): void {
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [db, q], { encoding: 'utf8' }).trim()
  const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`
  const rows = sql('select id || char(9) || path from workspaces').split('\n')
  for (const row of rows) {
    const [id, path] = row.split('\t')
    const dir = join(projects, id)
    mkdirSync(dir, { recursive: true })
    // The icon it was last seen with, set as its own: an empty folder would detect none.
    sql(`insert or ignore into kv (key, value)
           select ${quote(`icon:${id}`)}, json_extract(value, '$.icon.dataUri')
           from kv where key = ${quote(`iconDetected:${path}`)}
             and json_extract(value, '$.icon.dataUri') is not null;
         update workspaces set path = ${quote(dir)} where id = ${quote(id)};
         update chats set cwd = ${quote(dir)} where workspaceId = ${quote(id)} and cwd is not null;`)
  }
  sql("update chats set provider = 'claude'")
  // A to-do on top for the browser project and for each project of a shared name (TWIN_PROJECT).
  for (const name of [process.env.BROWSER_PROJECT, process.env.TWIN_PROJECT])
    if (name)
      sql(`insert into cards (id, workspaceId, title, status, createdAt, updatedAt)
             select 'pic-' || id, id, 'Look at ' || name || ' today', 'doing', ${Date.now()}, ${Date.now() + 1000}
             from workspaces where name = ${quote(name)}`)
  const byName = (name: string): string =>
    sql(
      `select id from workspaces where name = ${quote(name)} and coalesce(spaceId,'default') = 'default' limit 1`
    )
  const bare = process.env.BARE_PROJECT ? byName(process.env.BARE_PROJECT) : ''
  if (bare) sql(`delete from kv where key = ${quote(`icon:${bare}`)}`)
  const long = process.env.LONG_PROJECT ? byName(process.env.LONG_PROJECT) : ''
  if (long)
    sql(`update workspaces set name = name || ' and the whole relaunch of its website and ticket shop'
           where id = ${quote(long)}`)
  // Follow-ups from a second project too: two of the due ones move to the long-named one.
  if (long)
    sql(`update contacts set workspaceId = ${quote(long)}, followUp = '2026-01-01', ask = 'Venue for the opening night'
           where rowid in (select rowid from contacts where status in ('sent','not_sent')
             and followUp != '' and followUp <= date('now') order by followUp desc limit 2)`)
}

async function shots(page: Page, size: (w: number, h: number) => Promise<void>): Promise<void> {
  mkdirSync(OUT!, { recursive: true })
  const views: [string, string][] = [
    ['top', '.today-head'],
    ['ready', '[data-testid="today-ready"]'],
    ['todo', '.today-col[aria-label="To-do"]']
  ]
  for (const [w, h] of [
    [1440, 900],
    [900, 900]
  ]) {
    await size(w, h)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      // The sidebar is see-through (vibrancy): give it the backdrop the window has.
      await page.addStyleTag({
        content: `.sidebar{background:${theme === 'dark' ? '#26272e' : '#ececef'}!important}`
      })
      for (const [name, at] of views) {
        await page.evaluate((s) => {
          const scroll = document.querySelector('.today-scroll')!
          const el = document.querySelector(s)
          if (s === '.today-head' || !el) scroll.scrollTop = 0
          else
            scroll.scrollTop +=
              el.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8
        }, at)
        await page.waitForTimeout(600)
        await page.screenshot({ path: join(OUT!, `${TAG}-${w}-${theme}-${name}.png`) })
      }
    }
  }
}

test('real data: Today names each row’s project', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-today-proj-'))
  const [data, home, projects, fake] = ['data', 'home', 'p', 'bin'].map((d) => join(tmp, d))
  for (const d of [data, join(home, '.claude'), projects, fake]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  prepare(join(data, 'cove.db'), projects)
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      COVE_E2E_MCP_URL_FILE: join(tmp, 'mcp-url'),
      MCP_URL_FILE: join(tmp, 'mcp-url'),
      CHAT_FILE: join(tmp, 'chat'),
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const size = async (w: number, h: number): Promise<void> => {
      await app.evaluate(
        ({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setSize(ww, hh),
        [w, h]
      )
      await page.waitForTimeout(700)
    }
    await size(1440, 900)
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.whatsNewSeen', '999')
    })
    // The copy holds no window storage: a browser project gets a stand-in favicon.
    if (process.env.BROWSER_PROJECT)
      await page.evaluate(async (name) => {
        const all = [
          ...(await window.cove.storeTree()),
          { workspaces: (await window.cove.storeParked()).workspaces }
        ]
        const w = all.flatMap((g) => g.workspaces).find((x) => x.name === name)
        const svg =
          '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#c0392b"/><text x="16" y="24" font-size="22" fill="#fff" text-anchor="middle">J</text></svg>'
        if (w) localStorage.setItem(`favicon:${w.id}`, `data:image/svg+xml;base64,${btoa(svg)}`)
      }, process.env.BROWSER_PROJECT)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.waitForTimeout(4000)

    // Two finished chats (one under Chats, one in a project), marked unread as the row menu does.
    const marked = await page.evaluate(async () => {
      const own = new Set<string>()
      for (const o of await window.cove.conductorOverview()) {
        const st = await window.cove.conductorGet(o.workspaceId)
        if (!st) continue
        own.add(st.chatId)
        for (const x of st.sessions) own.add(x.chatId)
      }
      const plain = (await window.cove.chatListAll())
        .filter((c) => !own.has(c.id) && c.archivedAt == null && c.title)
        .sort((a, b) => b.updatedAt - a.updatedAt)
      const chats = plain.find((c) => c.workspaceId === '__desktop_chat__')
      const inProject = plain.find((c) => c.workspaceId !== '__desktop_chat__')
      return [chats, inProject].flatMap((c) =>
        c ? [{ chatId: c.id, workspaceId: c.workspaceId }] : []
      )
    })
    await app.evaluate(({ BrowserWindow }, list) => {
      const win = BrowserWindow.getAllWindows()[0]
      for (const m of list) win.webContents.send('chat:mark', { chatId: m.chatId, unread: true })
    }, marked)
    const count = marked.length

    // A running agent, and a chat under Chats that asks for a permission.
    const facts = await page.evaluate(async () => {
      const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces)
      let running = false
      for (const w of ws) {
        const st = await window.cove.conductorGet(w.id)
        const s = st?.sessions.find((x) => x.status !== 'closed' && x.state !== 'needs-you')
        if (!s) continue
        running = (await window.cove.conductorSend(s.chatId, 'Carry on, please.')).ok
        if (running) break
      }
      const asked = await window.cove.todayAsk('PERMIT: push it')
      return { running, asked }
    })
    console.log('FACTS', JSON.stringify(facts), 'finished chats', count)
    // One permission asked under Chats, one in a project's chat.
    if (facts.asked.ok)
      writeFileSync(
        join(tmp, 'chat'),
        [{ workspaceId: facts.asked.workspaceId, chatId: facts.asked.chatId }, ...marked.slice(1)]
          .map((m) => `ws=${m.workspaceId}&chat=${m.chatId}`)
          .join('\n')
      )
    await page.waitForTimeout(3000)

    await page.locator('.sidebar-dash-row', { hasText: 'Today' }).click()
    await expect(page.locator('.today h1')).toHaveText('Today')
    await page.waitForTimeout(4000)
    await shots(page, size)

    const seen = await page.evaluate(() => {
      const el = document.querySelector('.today') as HTMLElement
      const text = (s: string): string[] =>
        [...document.querySelectorAll(s)].map((x) => x.textContent ?? '')
      return {
        overflow: el.scrollWidth - el.clientWidth,
        projects: text('.today-proj-name'),
        tiles: document.querySelectorAll('.today-proj .project-tile').length,
        rows: text('.tr, .today-td, .today-follow-g').length,
        placeholder: text('.today-td small, .today-follow small').filter((t) =>
          /^Project( ·|$)/.test(t)
        ).length,
        asks: document.querySelectorAll('.tr-ask').length
      }
    })
    console.log('SEEN', JSON.stringify(seen))
    expect(seen.overflow).toBeLessThanOrEqual(1)
    if (TAG !== 'before') {
      expect(seen.placeholder).toBe(0)
      expect(seen.tiles).toBe(seen.projects.length)
    }
  } finally {
    await app.close()
  }
})
