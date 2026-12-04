import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Stale Needs-you cards on a CLONE of the real stores (COVE_PERF_DATA, cloned again here): opens
 * the app, reads every Conductor's sessions (`conductorGet`) and writes those in Needs you with the
 * ask and what the chat said after it to STALE_DUMP (JSON). STALE_SHOTS=<dir> + STALE_LABEL +
 * STALE_PROJECT save the Conductor's list light and dark. COVE_APP_OUT picks an old build.
 */
const DATA = process.env.COVE_PERF_DATA
const DUMP = process.env.STALE_DUMP
const SHOTS = process.env.STALE_SHOTS
const LABEL = process.env.STALE_LABEL ?? 'after'
const PROJECT = process.env.STALE_PROJECT ?? 'wepush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.exit(0)
`

test.skip(!DATA || !DUMP, 'set COVE_PERF_DATA and STALE_DUMP')

test('real data: which cards are in Needs you', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-st-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-st-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-st-data-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(APP_OUT, 'main', 'quiet.cjs'))
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'quiet.cjs')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.waitForTimeout(4000)
    const res = await page.evaluate(async () => {
      const ws = (await window.cove.conductorOverview?.()) ?? []
      const out: unknown[] = []
      for (const o of ws as { workspaceId: string; name?: string }[]) {
        const g = await window.cove.conductorGet(o.workspaceId)
        for (const s of g?.sessions ?? [])
          if (s.state === 'needs-you') out.push({ ws: o.name ?? o.workspaceId, ticket: s.ticket, chatId: s.chatId, title: s.title, why: s.stateWhy, ask: s.ask?.question, approval: !!s.approval, signIn: !!s.signIn })
      }
      return { ws, out }
    })
    writeFileSync(DUMP!, JSON.stringify(res, null, 1))
    // Every card in Needs you is a truly open ask: its question is the agent's last ask in the chat
    // and the person wrote nothing after it that was not a question back (read from the clone's own
    // database, by a rule written out here, not by the app's).
    const sql = (q: string): string =>
      execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
    for (const c of res.out as { chatId: string; ask?: string; ticket: number }[]) {
      if (!c.ask) continue
      const seq = Number(
        sql(
          `SELECT MAX(seq) FROM chat_events WHERE chatId='${c.chatId}' AND ((kind='assistant' AND instr(data, '\`\`\`ask') > 0) OR (kind='tool' AND instr(data, '"agentStatus"') > 0 AND instr(data, '"ask"') > 0))`
        )
      )
      const later = sql(
        `SELECT data FROM chat_events WHERE chatId='${c.chatId}' AND kind='user' AND seq > ${seq}`
      )
        .split('\n')
        .filter(Boolean)
        .map((d) => (JSON.parse(d) as { text?: string }).text ?? '')
        .filter((t) => !/^\s*\[(?:Superagent|Conductor)\]/.test(t))
        .filter((t) => !t.includes('?'))
      expect(later, `#${c.ticket} is in Needs you but the person answered: ${later[0]}`).toEqual([])
    }
    if (process.env.STALE_ABSENT) {
      const gone = process.env.STALE_ABSENT.split(',')
      const have = (res.out as { ws: string; ticket: number }[]).map((x) => `${x.ws}#${x.ticket}`)
      for (const g of gone) expect(have).not.toContain(g)
    }
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
      await page.waitForSelector('[data-testid=conductor-panel]:visible', { timeout: 30_000 })
      await page.waitForTimeout(1500)
      for (const t of ['light', 'dark']) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(SHOTS, `${LABEL}-list-${t}.png`) })
      }
    }
  } finally {
    await app.close()
  }
})
