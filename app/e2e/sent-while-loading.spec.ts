import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A message sent while a long conversation is still loading shows at once and stays, with its picture
 * (2026-12-22, "i sent something and the text is gone??"): the saved copy landed a moment later and
 * replaced it. The load is held back here so the moment is the same on every Mac.
 *
 * With COVE_PERF_DATA (a data_copy folder, cloned per run) it takes the person's own path: a Conductor
 * (SENT_PROJECT, default wepush) asleep, main starts its agent for a watch that is due, the chat is
 * opened, and text with a picture is sent. Every folder in the clone points at a scratch one, HOME is a
 * stand-in and so is claude. SENT_LOST=<text> also looks for a message lost before the fix, put back
 * (SENT_THUMB=<its kept picture>). SENT_SHOTS=<dir> saves light and dark. COVE_APP_OUT runs an older build.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.SENT_SHOTS
const LOST = process.env.SENT_LOST
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.SENT_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const note = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, sid, ...o }) + '\\n')
note({ start: true })
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + '\\n')
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', tools: [] })
let ms = 0
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.type !== 'user') continue
    const parts = [].concat(m.message.content)
    note({ at: Date.now(), text: parts.map((p) => p.text || (typeof p === 'string' ? p : '')).join(''), images: parts.filter((p) => p.type === 'image').length })
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Looked into it: nothing links the two.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done', duration_api_ms: (ms += 900) })
  }
})
process.stdin.on('end', () => process.exit(0))
`

type Line = { sid: string; start?: boolean; text?: string; images?: number }

test('a message sent while the chat loads stays, once, with its picture', async () => {
  test.setTimeout(240_000)
  const tmp = mkdtempSync(join(process.env.SENT_TMP ?? tmpdir(), 'cove-sent-'))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const log = join(tmp, 'log')
  const lines = (): Line[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line)
      : []
  const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q]).toString().trim()
  let main = { chat: '', sid: '' }
  if (DATA) {
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA, f), join(data, f)])
    if (process.env.SENT_THUMB) {
      mkdirSync(join(data, 'attachments'), { recursive: true })
      copyFileSync(process.env.SENT_THUMB, join(data, 'attachments', process.env.SENT_THUMB.split('/').pop()!))
    }
    const ws = sql(`select id from workspaces where name='${PROJECT}' limit 1`)
    const watch = { id: 'watch: e2e', cond: { kind: 'time', at: Date.now() + 15_000 }, then: 'E2E-NOTICE check the price cap', createdAt: Date.now() }
    const [chat, sid] = (process.env.SENT_CHAT
      ? sql(`select id, claudeSessionId from chats where id='${process.env.SENT_CHAT}'`)
      : sql(`select id, claudeSessionId from chats where workspaceId='${ws}' and pinned=1 limit 1`)
    ).split('|')
    main = { chat, sid }
    sql(`update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
         update workspaces set path='${proj}';
         delete from conductor_watches; delete from routines; delete from queued_sends;
         insert into conductor_watches values ('${ws}', 'watch: e2e', '${JSON.stringify(watch)}');
         update kv set value=coalesce((select nullif(spaceId,'') from workspaces where id='${ws}'),'default') where key='space.active';`)
  }
  const launch = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
    copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
    const app = await electron.launch({
      args: ['--use-mock-keychain', '--password-store=basic', entry],
      env: {
        ...process.env,
        COVE_E2E_QUIET: '1',
        COVE_NO_GIT_FETCH: '1',
        COVE_E2E_WATCH_MS: '1000',
        COVE_USER_DATA: data,
        ...(DATA ? {} : { COVE_E2E_PROJECT: proj }),
        COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
        COVE_E2E_AGY_BIN: '/usr/bin/false',
        FAKE_LOG: log,
        HOME: home,
        NODE_ENV: 'production'
      }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    return { app, page }
  }
  let { app, page } = await launch()
  /** Hold every whole-conversation load back this long, as a big one on a busy Mac takes. */
  const slowLoads = (ms: number): Promise<void> =>
    app.evaluate(({ ipcMain }, wait) => {
      const all = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
      const g = globalThis as unknown as { realLoad?: (...a: unknown[]) => unknown }
      const real = (g.realLoad ??= all.get('chat:load-snapshot')!)
      all.set('chat:load-snapshot', async (...a: unknown[]) => {
        const got = await real(...a)
        await new Promise((r) => setTimeout(r, wait))
        return got
      })
    }, ms)
  const open = async (): Promise<void> => {
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    if (DATA)
      await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    else await page.locator('.sidebar-item').filter({ hasText: 'proj' }).first().click()
    await page.locator('textarea.easy-input:visible').first().waitFor()
  }
  const say = async (text: string, picture = false): Promise<void> => {
    const input = page.locator('textarea.easy-input:visible').first()
    await input.click()
    if (picture) {
      await page.evaluate(async () => {
        const c = Object.assign(document.createElement('canvas'), { width: 640, height: 360 })
        const x = c.getContext('2d')!
        x.fillStyle = '#e8edf6'
        x.fillRect(0, 0, 640, 360)
        x.fillStyle = '#25324a'
        x.font = '28px sans-serif'
        x.fillText('This account is not available.', 60, 180)
        const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'))
        const dt = new DataTransfer()
        dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }))
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }))
      })
      await page.waitForTimeout(300)
    }
    await input.fill(text)
    await input.press('Enter')
  }
  const bubble = (text: string): ReturnType<Page['locator']> => page.locator('.easy-msg:visible', { hasText: text })
  const got = (text: string): Line[] => lines().filter((l) => l.text?.includes(text))
  const shots = async (name: string): Promise<void> => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
    }
  }
  try {
    if (DATA) {
      // Another project on screen; main starts the sleeping Conductor's agent for its notice.
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
      await expect.poll(() => got('E2E-NOTICE').length, { timeout: 60_000 }).toBe(1)
      expect(got('E2E-NOTICE')[0].sid).toBe(main.sid)
      await page.waitForTimeout(1500)
    } else {
      await page.evaluate(async () => {
        const tree = await window.cove.storeTree()
        await window.cove.chatCreate(tree.flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id)
      })
      await page.reload()
      await open()
      await say('OLDER question')
      await expect.poll(() => got('OLDER').length, { timeout: 30_000 }).toBe(1)
      await page.waitForTimeout(2500)
    }
    // The chat's view mounts now, and its conversation takes a while.
    await slowLoads(5000)
    await page.reload()
    await open()
    await page.waitForTimeout(800)
    const rowsBefore = await page.locator('.easy-msg:visible').count()
    await say('SENT-ONE also a scam?', true)
    await expect(bubble('SENT-ONE')).toHaveCount(1, { timeout: 3000 })
    // What was on screen stays on screen.
    const rowsAfter = await page.locator('.easy-msg:visible').count()
    await shots(`${DATA ? 'real' : 'plain'}-loading`)
    await expect.poll(() => got('SENT-ONE').length, { timeout: 30_000 }).toBe(1)
    await page.waitForTimeout(7000)
    const seen = async (text: string): Promise<{ bubbles: number; pictures: number }> => ({
      bubbles: await bubble(text).count(),
      pictures: await bubble(text).locator('img').count()
    })
    const once = { bubbles: 1, pictures: 1 }
    const result: Record<string, unknown> = { rowsBefore, rowsAfter, loaded: await seen('SENT-ONE') }
    await shots(`${DATA ? 'real' : 'plain'}-loaded`)
    console.log(JSON.stringify(result))
    expect(rowsAfter).toBeGreaterThanOrEqual(Math.min(rowsBefore, 2))
    expect(result.loaded).toEqual(once)

    if (DATA) {
      // Another project and back.
      await page.locator('.sidebar-item').filter({ hasText: `${PROJECT}-portal` }).first().click()
      await page.waitForTimeout(1500)
      await open()
      await page.waitForTimeout(1500)
      result.switched = await seen('SENT-ONE')
      expect(result.switched).toEqual(once)
    }

    // A reload before the load has landed.
    await page.reload()
    await open()
    await page.waitForTimeout(500)
    await say('SENT-TWO and this one?', true)
    await expect(bubble('SENT-TWO')).toHaveCount(1, { timeout: 3000 })
    await expect.poll(() => got('SENT-TWO').length, { timeout: 4000 }).toBe(1)
    await page.reload()
    await slowLoads(0)
    await open()
    await page.waitForTimeout(8000)
    result.reloaded = [await seen('SENT-ONE'), await seen('SENT-TWO')]
    expect(result.reloaded).toEqual([once, once])

    if (LOST) {
      const lost = page.locator('.easy-msg', { hasText: LOST })
      const top = async (): Promise<number> => ((await lost.count()) ? (await lost.first().boundingBox())!.y : -1)
      await page.locator('.easy-msg:visible').last().hover()
      for (let i = 0; i < 80 && (await top()) < 260; i++) {
        await page.mouse.wheel(0, -150)
        await page.waitForTimeout(120)
      }
      await page.waitForTimeout(800)
      result.lost = [await lost.count(), await lost.locator('img').count()]
      await shots('real-put-back')
      expect(result.lost).toEqual([1, 1])
    }

    // Quit and open again.
    await app.close()
    ;({ app, page } = await launch())
    await page.reload()
    await open()
    await page.waitForTimeout(6000)
    result.restarted = [await seen('SENT-ONE'), await seen('SENT-TWO')]
    console.log(JSON.stringify(result))
    expect(result.restarted).toEqual([once, once])
    // The agent and the log the phone reads got each once.
    await app.close()
    // (A Conductor's state block quotes the person's earlier words, so SENT-ONE is also in SENT-TWO's.)
    expect(got('SENT-ONE').filter((l) => !l.text!.includes('SENT-TWO')).map((l) => l.images)).toEqual([1])
    expect(got('SENT-TWO').map((l) => l.images)).toEqual([1])
    expect(sql(`select count(*) from chat_events where kind='user' and data glob '*"text":"SENT-*'`)).toBe('2')
  } finally {
    await app.close().catch(() => undefined)
  }
})
