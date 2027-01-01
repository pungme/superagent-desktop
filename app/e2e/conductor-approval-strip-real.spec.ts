import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { pressAsk } from './stand-in'
import { join } from 'path'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The agents' permission strip above Main's message box, on a COPY of the user's real stores
 * (COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite; cloned again here, so
 * the folder is never written). Every agent of the project open (17+), one running, Main's real
 * transcript (thousands of rows, pictures, errors). The 2026-12-01 screenshot's case: "landing video
 * #217 wants to run: sed -i '' … index.html and 11 more", first alone, then with two more waiting.
 *
 * Checks: the strip sits under the conversation (the transcript ends above it, still pinned to its
 * newest message), Show command opens upward with its own scroll, "+2 more" lists them, the keys
 * (⌘⇧↓ pages, ⌘I inspects, a typed box keeps ⌘⌫ and ⌘↩, ⌘↩ on an empty box approves, Esc on the
 * strip denies, ⌘⌫ denies), and with nothing pending ⌘↩ sends.
 * APPROVAL_SHOTS=<folder> saves 2x views, light and dark; APPROVAL_LABEL names them (before/after);
 * APPROVAL_BEFORE=1 only takes the pictures, for an old build (COVE_APP_OUT).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.APPROVAL_SHOTS
const LABEL = process.env.APPROVAL_LABEL ?? 'after'
const BEFORE = !!process.env.APPROVAL_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.APPROVAL_PROJECT ?? 'superagent'
const T = { first: 217, second: 216, third: 212, running: 214 }

const SED = [
  "cd /Users/pungme/HOBBY/superagent/.superagent/landing-video/film && sed -i '' '/^const THUMB = /d;/^const LIGHT = /d' index.html && rm -f",
  '  ./shots/thumb-*.png ./shots/light-*.png && node build.mjs --scenes 1-12 --out ./render && ffmpeg -y -framerate 60 -i ./render/%05d.png',
  '  -c:v libx264 -pix_fmt yuv420p -crf 16 ../landing-video.mp4 && ls -la ../landing-video.mp4 && open -R ../landing-video.mp4',
  '  && echo done && git status --short && git diff --stat && du -sh ./render && rm -rf ./render/tmp && echo cleaned'
].join('\n')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
process.stdin.on('data', () => {
  out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Working on it.' }] } })
  setInterval(() => {}, 1000)
})
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and APPROVAL_SHOTS')

test('real data: the approval strip sits above the message box, with its keys', async () => {
  test.setTimeout(400_000)
  mkdirSync(OUT!, { recursive: true })
  const fake = mkdtempSync(join(tmpdir(), 'cove-aps-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-aps-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-aps-data-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [db, q], { encoding: 'utf8' }).trim()
  const wsId = sql(
    `SELECT id FROM workspaces WHERE name = '${PROJECT}' AND conductorChatId IS NOT NULL`
  )
  const main = sql(`SELECT conductorChatId FROM workspaces WHERE id = '${wsId}'`)
  const idOf = (n: number): string =>
    sql(`SELECT id FROM chats WHERE conductorParentId = '${main}' AND ticketNumber = ${n}`)
  const ids = {
    first: idOf(T.first),
    second: idOf(T.second),
    third: idOf(T.third),
    running: idOf(T.running)
  }
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId = '${main}'`)
  console.log(
    'AGENTS',
    sql(`SELECT COUNT(*) FROM chats WHERE conductorParentId='${main}'`),
    'MAIN EVENTS',
    sql(`SELECT COUNT(*) FROM chat_events WHERE chatId='${main}'`)
  )

  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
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
    const mcp = readFileSync(join(fake, 'mcp-url.txt'), 'utf8')
    const theme = async (t: 'light' | 'dark'): Promise<void> => {
      await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
      await page.waitForTimeout(300)
    }
    const both = async (n: string, f: () => Promise<Buffer | void>): Promise<void> => {
      for (const t of ['light', 'dark'] as const) {
        await theme(t)
        const png = await f()
        if (png) writeFileSync(join(OUT!, `${LABEL}-${n}-${t}.png`), png)
      }
      await theme('light')
    }
    const ask = (chat: string, command: string): Promise<string> =>
      fetch(`${mcp}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chat)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'permission_prompt',
            arguments: { tool_name: 'Bash', input: { command } }
          }
        })
      })
        .then((r) => r.text())
        .catch(() => '')

    // A running agent.
    await page.evaluate((id) => window.cove.conductorSend(id, 'go on'), ids.running)

    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    const mainChat = page.locator(`[data-chat-view="${main}"]`).first()
    await expect(mainChat).toBeVisible()
    const strip: Locator = page.getByTestId('conductor-escalations')
    // A button's word, without its key hint.
    const words = (l: Locator): Promise<string[]> =>
      l
        .locator('button')
        .evaluateAll((bs) => bs.map((b) => b.firstChild?.textContent?.trim() ?? ''))

    // One request: #217's long sed, like the screenshot.
    const a1 = ask(ids.first, SED)
    await expect(strip).toContainText('landing video', { timeout: 15_000 })
    await page.waitForTimeout(1200)
    await both('one', () => page.screenshot())
    await both('one-chat', () => mainChat.screenshot())

    if (!BEFORE) {
      // Below the conversation, right above the message box, and the transcript still ends at
      // its newest message.
      const geo = await page.evaluate((id) => {
        const chat = document.querySelector(`[data-chat-view="${id}"]`)!
        const s = chat.querySelector('[data-testid=conductor-escalations]')!.getBoundingClientRect()
        const row = chat.querySelector('.easy-input-row')!.getBoundingClientRect()
        const sc = chat.querySelector('.easy-scroll') as HTMLElement
        const t = sc.getBoundingClientRect()
        return {
          stripTop: s.top,
          stripBottom: s.bottom,
          rowTop: row.top,
          scrollBottom: t.bottom,
          fromEnd: sc.scrollHeight - sc.scrollTop - sc.clientHeight,
          stripH: s.height
        }
      }, main)
      console.log('GEO one', JSON.stringify(geo))
      expect(geo.stripBottom).toBeLessThanOrEqual(geo.rowTop + 1)
      expect(geo.rowTop - geo.stripBottom).toBeLessThan(24)
      expect(geo.scrollBottom).toBeLessThanOrEqual(geo.stripTop + 1)
      expect(geo.fromEnd).toBeLessThan(4)
      // Compact: one line and the buttons (beside it when they fit, else on a second row).
      expect(geo.stripH).toBeLessThan(72)
      await expect(strip.getByTestId('approval-strip-approve')).toHaveText(/^Allow\s*⌘↩$/)
      await expect(strip.getByTestId('approval-strip-approve')).toHaveAttribute('title', /⌘↩/)
      await expect(strip.getByTestId('approval-strip-deny')).toHaveText(/^Deny\s*⌘⌫$/)
      await expect(strip.getByTestId('approval-strip-inspect')).toHaveText(/^Inspect\s*⌘I$/)

      // The same request on the agent's card: the same words, order and pills (one component).
      const card = page.locator(
        `[data-testid=conductor-panel]:visible [data-testid=conductor-session][data-chat="${ids.first}"]`
      )
      await expect(card.getByTestId('conductor-buttons')).toBeVisible({ timeout: 10_000 })
      expect(await words(card.getByTestId('conductor-buttons'))).toEqual([
        'Allow',
        'Deny',
        'Inspect'
      ])
      expect(await words(strip.getByTestId('approval-strip-buttons'))).toEqual([
        'Allow',
        'Deny',
        'Inspect'
      ])
      const look = (l: Locator): Promise<string> =>
        l.evaluate((b) => {
          const c = getComputedStyle(b)
          return [c.backgroundColor, c.color, c.borderRadius, c.fontWeight].join(' ')
        })
      expect(await look(card.getByTestId('conductor-approve'))).toBe(
        await look(strip.getByTestId('approval-strip-approve'))
      )
      expect(await look(card.getByTestId('conductor-deny'))).toBe(
        await look(strip.getByTestId('approval-strip-deny'))
      )
      await both('one-card', () => card.screenshot())

      // Show command opens upward (the card's own two-line preview with Show all); the line and
      // buttons stay where they were.
      const before = await strip.getByTestId('approval-strip-approve').boundingBox()
      await strip.getByTestId('approval-show-command').click()
      await expect(strip.getByTestId('approval-command')).toContainText('sed -i')
      const after = await strip.getByTestId('approval-strip-approve').boundingBox()
      expect(Math.abs(after!.y - before!.y)).toBeLessThan(2)
      await strip.getByTestId('approval-show-all').click()
      await page.waitForTimeout(400)
      await both('one-command', () => mainChat.screenshot())
      await strip.getByTestId('approval-show-command').click()
    }

    // Two more waiting.
    const a2 = ask(ids.second, 'git push origin main')
    const a3 = ask(ids.third, 'rm -rf node_modules && npm install')
    if (BEFORE) await expect(strip).toContainText('rm -rf', { timeout: 15_000 })
    else
      await expect(strip.getByTestId('approval-strip-more')).toContainText('+2 more', {
        timeout: 15_000
      })
    await page.waitForTimeout(800)
    await both('several', () => page.screenshot())
    await both('several-chat', () => mainChat.screenshot())
    if (BEFORE) return

    await strip.getByTestId('approval-strip-more').click()
    await expect(strip.getByTestId('approval-strip-list').locator('li')).toHaveCount(3)
    await both('several-list', () => mainChat.screenshot())
    await strip.getByTestId('approval-strip-more').click()

    // Keys, from the message box.
    const box = mainChat.locator('textarea.easy-input')
    await box.click()
    const shown = (): Promise<string> => strip.getByTestId('approval-what').innerText()
    const firstLine = await shown()
    await page.keyboard.press('Meta+Shift+ArrowDown')
    await expect.poll(shown).not.toBe(firstLine)
    await page.keyboard.press('Meta+Shift+ArrowUp')
    await expect.poll(shown).toBe(firstLine)

    // A typed box keeps its keys: ⌘⌫ deletes the line, the request stays.
    await box.fill('a draft for Main')
    await page.keyboard.press('Meta+Backspace')
    await expect(box).toHaveValue('')
    await expect(strip.getByTestId('approval-strip-more')).toContainText('+2 more')

    const settled: string[] = []
    for (const p of [a1, a2, a3]) void p.then((r) => settled.push(r))

    // ⌘I opens the asking agent beside Main; its own chat shows the same request with the same
    // buttons, and answering there takes it off the strip at once (one request).
    await page.keyboard.press('Meta+i')
    await expect(page.locator('[data-testid=conductor-inspector]:visible')).toHaveCount(1, {
      timeout: 15_000
    })
    const guard = page.locator('[data-testid=guard-buttons]:visible')
    await expect(guard).toHaveCount(1, { timeout: 15_000 })
    expect(await words(guard)).toEqual(['Allow', 'Deny', 'Allow for this turn'])
    await page.waitForTimeout(600)
    await both('opened', () => page.screenshot())
    // The first click into the opened agent gives it the keyboard; its buttons must not move
    // under the pointer (they did: the key hints appeared and the click landed beside Deny).
    const deny = guard.getByTestId('guard-deny')
    const at0 = await deny.boundingBox()
    await pressAsk(deny)
    const at1 = await deny.boundingBox().catch(() => null)
    if (at1) expect(Math.abs(at1.x - at0!.x) + Math.abs(at1.width - at0!.width)).toBeLessThan(1)
    await expect(strip.getByTestId('approval-strip-more')).toContainText('+1 more', {
      timeout: 500
    })
    await expect.poll(() => settled.length).toBe(1)
    expect(settled[0]).toContain('deny')
    await page.locator('[aria-label="Back to all agents"]').first().click()
    await both('two-left', () => mainChat.screenshot())

    // Allow on a card: off the strip at once.
    const waitingCards = page.locator(
      '[data-testid=conductor-panel]:visible [data-testid=conductor-session] [data-testid=conductor-approve]'
    )
    await expect(waitingCards).toHaveCount(2, { timeout: 10_000 })
    await waitingCards.first().click()
    await expect(strip.getByTestId('approval-strip-more')).toHaveCount(0, { timeout: 500 })
    await expect.poll(() => settled.length).toBe(2)
    expect(settled[1]).toContain('allow')

    // ⌘↩ on the empty box approves the last one shown.
    await box.click()
    await expect(box).toHaveValue('')
    await page.keyboard.press('Meta+Enter')
    await expect.poll(() => settled.length).toBe(3)
    expect(settled[2]).toContain('allow')
    await expect(strip).toHaveCount(0)

    // Esc with the strip focused denies; ⌘⌫ on the empty box denies.
    const a4 = ask(idOf(211), 'npm publish')
    await expect(strip).toBeVisible({ timeout: 15_000 })
    await strip.focus()
    await page.keyboard.press('Escape')
    expect(await a4).toContain('deny')
    const a5 = ask(idOf(210), 'git push --force origin main')
    await expect(strip).toBeVisible({ timeout: 15_000 })
    await box.click()
    await page.keyboard.press('Meta+Backspace')
    expect(await a5).toContain('deny')
    await expect(strip).toHaveCount(0)

    // Nothing pending: ⌘↩ is Send again.
    await box.fill('strip check: nothing pending')
    await page.keyboard.press('Meta+Enter')
    await expect(box).toHaveValue('', { timeout: 5000 })
    await expect(mainChat.locator('.easy-scroll')).toContainText('strip check: nothing pending')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [fake, home, data]) rmSync(d, { recursive: true, force: true })
  }
})
