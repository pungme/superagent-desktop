import { expect, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { ownHook } from '../src/test/own-app'

/**
 * The app on a clone of real stores for the decision card's tests: stand-in agents, a home of its own, every
 * project folder a scratch one. A stand-in answers "SAY <base64>" with that text.
 */
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const fs = require('fs')
if (process.env.COVE_HOOK_URL) fs.writeFileSync(process.env.FAKE_LOG + '.hook', process.env.COVE_HOOK_URL)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const t = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, t + '\\n---\\n')
    const turn = /TURN ([A-Za-z0-9+/=]+)/.exec(t)
    if (turn) {
      for (const part of JSON.parse(Buffer.from(turn[1], 'base64').toString()))
        out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [part] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
      continue
    }
    const say = [...t.matchAll(/SAY ([A-Za-z0-9+/=]+)/g)].pop()
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: say ? Buffer.from(say[1], 'base64').toString() : 'Noted, going ahead.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
}).on('end', () => process.exit(0))
`

export interface DecisionApp {
  app: ElectronApplication
  page: Page
  ws: string
  main: string
  /** The agents, newest first. */
  agents: string[]
  home: string
  /** A script of the project's own, and one that prints as "kubectl" from the home folder. */
  chatScript: string
  stack: string
  kube: string
  tool: (chat: string, name: string, args: object) => Promise<string>
  /** What the chat's Claude would send its hooks (once a stand-in ran). */
  hook: (chat: string, event: string, body: object) => Promise<string>
  show: (chat: string) => Promise<void>
  /** The agent asks this question at the end of its turn. */
  ask: (chat: string, spec: object, before?: string) => Promise<void>
  /** The agent's whole turn: its content blocks ("TURN <base64>"), one message each. */
  turn: (chat: string, blocks: object[]) => Promise<void>
  said: () => string[]
  size: (w: number, h: number) => Promise<void>
  shoot: (name: string, at?: Locator) => Promise<void>
  keep: (chat: string, name: string, value: string) => Promise<void>
  /** Reads the clone's store. */
  sql: (q: string) => string
  close: () => Promise<void>
}

/** `quiet`: nothing the real day left behind goes on in the clone: no message or watch still to come, no open question,
 *  no simulator pane (the simulators are the Mac's real ones). */
export async function startDecisions(o: { data: string; shots?: string; project?: string; agents?: number; quiet?: boolean }): Promise<DecisionApp> {
  const tmp = realpathSync(mkdtempSync('/tmp/decisions-'))
  const [home, data, fake] = ['home', 'data', 'fake'].map((n) => join(tmp, n))
  for (const d of [home, data, fake, join(home, '.claude'), join(home, '.local/bin')]) mkdirSync(d, { recursive: true })
  for (const f of ['claude', 'codex', 'agy'])
    for (const d of [fake, join(home, '.local/bin')]) {
      writeFileSync(join(d, f), FAKE)
      chmodSync(join(d, f), 0o755)
    }
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(o.data, f), join(data, f)])
  const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const ws = o.project
    ? sql(`SELECT id FROM workspaces WHERE name = '${o.project}' AND conductorChatId IS NOT NULL`)
    : sql(`SELECT w.id FROM workspaces w JOIN chats c ON c.conductorParentId = w.conductorChatId GROUP BY w.id ORDER BY count(*) DESC LIMIT 1`)
  const main = sql(`SELECT conductorChatId FROM workspaces WHERE id = '${ws}'`)
  const agents = sql(`SELECT id FROM chats WHERE conductorParentId = '${main}' ORDER BY ticketNumber DESC LIMIT ${o.agents ?? 5}`).split('\n')
  sql(`UPDATE chats SET conductorClosedAt = COALESCE(conductorClosedAt, 1) WHERE conductorParentId = '${main}'`)
  sql(`UPDATE chats SET conductorClosedAt = NULL, conductorState = 'waiting', provider = 'claude', model = NULL WHERE id IN (${agents.map((a) => `'${a}'`).join(',')})`)
  sql(`UPDATE kv SET value = (SELECT COALESCE(spaceId, 'default') FROM workspaces WHERE id = '${ws}') WHERE key = 'space.active'`)
  if (o.quiet) {
    const has = (t: string): boolean => sql(`SELECT count(*) FROM sqlite_master WHERE name = '${t}'`) === '1'
    for (const t of ['queued_sends', 'conductor_watches']) if (has(t)) sql(`DELETE FROM ${t}`)
    sql(`DELETE FROM kv WHERE key = 'restartResume.running' OR key LIKE 'conductor.held:%' OR key LIKE 'sim.%' OR key LIKE 'simOpen:%' OR key LIKE 'cove.simDevice%'`)
    sql(`UPDATE chats SET conductorKeepOff = 1, keepUntilDone = 0`)
    sql(`DELETE FROM chat_events WHERE (data LIKE '%\`\`\`ask%' OR data LIKE '%agent_status%') AND chatId IN (SELECT id FROM chats WHERE conductorParentId IS NOT NULL
         UNION SELECT conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL)`)
  }
  // Each project keeps the icon it was last seen with: its scratch folder would show none.
  sql(`INSERT OR IGNORE INTO kv (key, value) SELECT 'icon:' || w.id, json_extract(k.value, '$.icon.dataUri') FROM workspaces w
       JOIN kv k ON k.key = 'iconDetected:' || w.path WHERE json_extract(k.value, '$.icon.dataUri') IS NOT NULL`)
  for (const [t, c] of [['workspaces', 'path'], ['chats', 'cwd']] as const)
    for (const p of sql(`SELECT DISTINCT ${c} FROM ${t} WHERE ${c} IS NOT NULL AND ${c} != ''`).split('\n').filter(Boolean)) {
      const to = join(home, 'projects', p.replace(/^\/+/, ''))
      mkdirSync(to, { recursive: true })
      const q = (x: string): string => x.replace(/'/g, "''")
      sql(`UPDATE ${t} SET ${c} = '${q(to)}' WHERE ${c} = '${q(p)}'`)
    }
  expect(sql(`SELECT count(*) FROM workspaces WHERE path != '' AND path NOT LIKE '${home}/%'`)).toBe('0')
  const stack = join(sql(`SELECT path FROM workspaces WHERE id = '${ws}'`), '.superagent/chat-test/stack')
  mkdirSync(stack, { recursive: true })
  const chatScript = join(stack, 'chat.mjs')
  writeFileSync(chatScript, `console.log('talked', process.argv[2], !!process.env.OPENROUTER_API_KEY)\n`)
  for (const f of ['local.settings', 'turns.json']) writeFileSync(join(stack, f), '{}')
  const kube = join(home, 'Library/cache/tools/bin/kubectl')
  mkdirSync(join(kube, '..'), { recursive: true })
  writeFileSync(kube, '#!/bin/sh\necho made-up pods\n')
  chmodSync(kube, 0o755)
  if (o.shots) mkdirSync(o.shots, { recursive: true })
  const urlFile = join(fake, 'mcp-url.txt')
  const log = join(fake, 'messages.log')
  const out = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
  const entry = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', '--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_STRICT_MCP: '1',
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      FAKE_LOG: log,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  const err: string[] = []
  app.process().stderr?.on('data', (d) => err.push(String(d)))
  app.process().on('exit', (code, signal) => (code || signal) && console.log('the app ended:', code, signal, err.join('').slice(-1500)))
  const close = async (): Promise<void> => {
    await app.close().catch(() => undefined)
    rmSync(tmp, { recursive: true, force: true })
  }
  try {
    const page = await app.firstWindow()
    page.on('pageerror', (e) => console.log('PAGE ERROR', e.message))
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate((m) => {
      for (const k of ['cove.onboarded', 'cove.connectionsOffered', 'cove.e2e', 'cove.sidebarCollapsed']) localStorage.setItem(k, '1')
      for (const k of ['cove.agentsHidden', ...['paneOpen', 'filesOpen', 'boardOpen', 'termOpen', 'simOpen'].map((x) => `${x}:${m}`)]) localStorage.setItem(k, '0')
    }, main)
    const size = async (w: number, h: number): Promise<void> => {
      // Playwright now and then loses its own answer to a clean-up of memory in main (logins-hand): ask again.
      for (let i = 1; ; i++)
        try {
          await app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setSize(x, y), [w, h])
          break
        } catch (e) {
          if (i > 5 || !/promise was garbage collected/.test(String(e))) throw e
        }
      await page.waitForTimeout(500)
    }
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    type State = { activeWorkspaceId: string | null; activeChatId: Record<string, string>; selectChat(w: string, c: string): void; setActive(w: string): void }
    const show = (id: string): Promise<void> =>
      expect
        .poll(
          () =>
            page.evaluate(
              ([w, c]) => {
                const s = (window as unknown as { __store: { getState(): State } }).__store.getState()
                const on = s.activeWorkspaceId === w && s.activeChatId[w] === c
                if (!on) {
                  s.setActive(w)
                  s.selectChat(w, c)
                }
                return on
              },
              [ws, id] as const
            ),
          { timeout: 60_000 }
        )
        .toBe(true)
    // The app asks the system who calls, for 5 s at most; on a crowded Mac that runs out and it refuses,
    // before anything is done.
    const UNKNOWN_CALLER = "only this chat's own agent"
    /** The chat's own project: a test may ask from a chat of another one. */
    const projectOf = (id: string): string => sql(`SELECT workspaceId FROM chats WHERE id = '${id}'`)
    const tool = async (id: string, name: string, args: object, again = 3): Promise<string> => {
      const at = projectOf(id)
      try {
        // Playwright now and then loses its own answer for good: ask again, before anything is sent.
        const token = (): Promise<string> =>
          app.evaluate(
            (_e, [w, c, p]) => {
              const g = globalThis as unknown as { __mcpToken: (w: string, c: string) => string; __loginTestCaller: (c: string, p: number) => void }
              g.__loginTestCaller(c as string, p as number)
              return g.__mcpToken(w as string, c as string)
            },
            [at, id, process.pid]
          )
        const lost = (): Promise<null> => new Promise((r) => setTimeout(() => r(null), 5000))
        let k: string | null = null
        for (let i = 0; !k && i < 4; i++) k = await Promise.race([token().catch(() => null), lost()])
        if (!k) return 'CALL NEVER SENT: no token from the app'
        const res = await fetch(`${readFileSync(urlFile, 'utf8')}?ws=${at}&chat=${id}&k=${k}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Connection: 'close' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
        })
        const t = await res.text()
        const m = JSON.parse(t.startsWith('{') ? t : t.split('\n').find((l) => l.startsWith('data: '))!.slice(6))
        const said = m.error ? `ERROR: ${m.error.message}` : m.result.content.map((c: { text?: string }) => c.text ?? '').join('\n')
        return again && said.includes(UNKNOWN_CALLER) ? tool(id, name, args, again - 1) : said
      } catch (e) {
        return `CALL ENDED: ${e}`
      }
    }
    const hook = async (id: string, event: string, body: object): Promise<string> => {
      await expect.poll(() => existsSync(`${log}.hook`), { timeout: 40_000 }).toBe(true)
      const sid = sql(`SELECT claudeSessionId FROM chats WHERE id = '${id}'`)
      const url = ownHook(readFileSync(`${log}.hook`, 'utf8'), app.process().pid)
      const r = await fetch(`${url}/${event}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Connection: 'close', 'x-cove-workspace': projectOf(id) },
        body: JSON.stringify({ session_id: sid, hook_event_name: event, ...body })
      })
      return r.text()
    }
    const said = (): string[] =>
      existsSync(log) ? readFileSync(log, 'utf8').split('\n---\n').map((s) => s.trim()).filter(Boolean) : []
    const ask = async (id: string, spec: object, before = 'It is ready.'): Promise<void> => {
      const text = `${before}\n\n\`\`\`ask\n${JSON.stringify(spec)}\n\`\`\``
      const r = await page.evaluate(([c, t]) => window.cove.conductorSend(c, t), [id, `SAY ${Buffer.from(text).toString('base64')}`] as const)
      expect(r.ok).toBe(true)
    }
    const turn = async (id: string, blocks: object[]): Promise<void> => {
      const r = await page.evaluate(([c, t]) => window.cove.conductorSend(c, t), [id, `TURN ${Buffer.from(JSON.stringify(blocks)).toString('base64')}`] as const)
      expect(r.ok).toBe(true)
    }
    const shoot = async (name: string, at?: Locator): Promise<void> => {
      if (!o.shots) return
      for (const d of [true, false]) {
        await app.evaluate(({ nativeTheme }, x) => void (nativeTheme.themeSource = x ? 'dark' : 'light'), d)
        await page.emulateMedia({ colorScheme: d ? 'dark' : 'light' })
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'), d)
        await page.waitForTimeout(350)
        await (at ?? page).screenshot({ path: join(o.shots, `${name}-${d ? 'dark' : 'light'}.png`) })
      }
    }
    /** A made-up key, pasted in an agent's own chat. */
    const keep = async (id: string, name: string, value: string): Promise<void> => {
      await show(id)
      const kept = tool(id, 'ask_for_key', { reason: 'For the test chats.', keys: [{ name }] })
      const box = page.locator('[data-testid="key-card"]:visible')
      await expect(box).toBeVisible({ timeout: 60_000 })
      await box.getByTestId('key-input').evaluate((el, v) => {
        const dt = new DataTransfer()
        dt.setData('text/plain', v)
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      }, value)
      await box.getByTestId('key-save').click()
      expect(await kept).toContain('Saved')
    }
    return { app, page, ws, main, agents, home, chatScript, stack, kube, tool, hook, show, ask, turn, said, size, shoot, keep, sql, close }
  } catch (e) {
    await close()
    throw e
  }
}
