import { test, expect, _electron as electron } from '@playwright/test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/**
 * Writing to an agent from its expanded card (2026-11-30): a one-line composer at the bottom of
 * the card's details. Enter sends through the agent's own send path, Shift+Enter is a new line,
 * a dropped picture goes with it, the message shows in the card's tail at once, the input clears
 * and keeps the keys, the card stays open, a busy agent says the message waits, Esc lets go, and
 * typing never remounts a card. SHOT=<folder> saves light and dark pictures.
 */
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
const ev = (chat: string, seq: number, kind: string, d: object): string =>
  `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES(${q(chat)},${seq},${Date.now() + seq},${q(kind)},${q(JSON.stringify({ kind, ...d }))});`
const sql = (db: string, text: string): void => {
  execFileSync('/usr/bin/sqlite3', [db], { input: text })
}

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.type === 'image' ? '[image ' + p.source.media_type + ']' : (p.text || '')).join('')
    fs.appendFileSync(process.env.FAKE_LOG, text + '\\n---\\n')
    const reply = () => {
      out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Noted, carrying on.' }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
    }
    if (text.includes('slowly')) setTimeout(reply, 6000); else reply()
  }
})
`


test('an expanded card has its own composer that writes to the agent', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-cc-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-cc-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-cc-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-cc-home-'))
  const log = join(fake, 'messages.log')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# demo\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const launch = (withFake: boolean): ReturnType<typeof electron.launch> =>
    electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: proj,
        ...(withFake
          ? { COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), FAKE_LOG: log, HOME: home }
          : {}),
        NODE_ENV: 'production'
      }
    })
  let app = await launch(false)
  try {
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const ids: string[] = []
      for (const title of ['Messages replay animation', 'Score badge', 'Scroll fix']) {
        const id = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(id, { title })
        ids.push(id)
      }
      await window.cove.conductorEnable(w.id, ids)
      return ids
    })
    await page.waitForTimeout(500)
    await app.close()
    sql(
      join(data, 'cove.db'),
      [
        'BEGIN;',
        ...made.flatMap((id, i) => [
          ev(id, 1, 'user', { text: `Look into thing ${i}` }),
          ev(id, 2, 'assistant', { text: `Still tracing thing ${i}; reading the receipt render now.` })
        ]),
        'COMMIT;'
      ].join('\n')
    )

    app = await launch(true)
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    const shot = async (name: string): Promise<void> => {
      if (!process.env.SHOT) return
      mkdirSync(process.env.SHOT, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(process.env.SHOT, `composer-${name}-${theme}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }

    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    const id = made[0]
    const card = page.locator(`[data-testid=conductor-session][data-chat="${id}"]`)
    await expect(card).toBeVisible({ timeout: 15_000 })
    // Not expanded: no composer.
    await expect(card.getByTestId('card-composer')).toHaveCount(0)
    // The toolbar shows for the card the pointer rests on (lib/hover-intent.ts).
    await card.hover()
    await card.getByRole('button', { name: 'Show details' }).click()
    await card.getByRole('button', { name: 'Peek' }).click()
    const input = card.getByTestId('card-composer-input')
    await expect(input).toBeVisible()
    await expect(input).toHaveAttribute('placeholder', /^Message #\d+…$/)

    // Typing and sending never remount a card (the flashing that was fixed must not come back):
    // every card element is marked now and must be the same element at the end.
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('[data-testid=conductor-session]'))
        (el as unknown as { __kept: boolean }).__kept = true
    })

    // A click in it neither collapses nor opens the card.
    await input.click()
    await expect(card.getByRole('button', { name: 'Hide details' })).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('[data-testid=conductor-inspector]')).toHaveCount(0)

    // Shift+Enter is a new line, Enter sends.
    await input.pressSequentially('Also check the receipt row')
    await input.press('Shift+Enter')
    await input.pressSequentially('and the arrival text')
    await expect(input).toHaveValue('Also check the receipt row\nand the arrival text')
    const grown = await input.evaluate((el) => el.getBoundingClientRect().height)
    await shot('typing')
    await input.press('Enter')
    await expect(input).toHaveValue('')
    await expect(input).toBeFocused()
    await page.waitForTimeout(1500)
    await expect(input).toBeFocused()
    expect(await input.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(grown)
    await expect(card.getByRole('button', { name: 'Hide details' })).toHaveAttribute('aria-expanded', 'true')
    // In the card's tail at once, and at the agent.
    await expect(card.locator('.cd-peek')).toContainText('Also check the receipt row', { timeout: 1500 })
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''), { timeout: 15_000 })
      .toContain('Also check the receipt row\nand the arrival text')

    // A dropped picture goes with the next message.
    await card.getByTestId('card-composer').evaluate((el) => {
      const b = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
      const bytes = new Uint8Array(b.length)
      for (let i = 0; i < b.length; i++) bytes[i] = b.charCodeAt(i)
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
    })
    await expect(card.locator('.cc-pic')).toHaveCount(1)
    await input.fill('Here is what I see')
    await input.press('Enter')
    await expect(card.locator('.cc-pic')).toHaveCount(0)
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''), { timeout: 15_000 })
      .toMatch(/Here is what I see[\s\S]*\[image image\/png\]|\[image image\/png\][\s\S]*Here is what I see/)

    // A busy agent: the message waits for its turn, and the composer says so.
    await input.fill('Work through it slowly')
    await input.press('Enter')
    await expect(card.getByTestId('card-composer-hint')).toContainText('waits for its turn', { timeout: 5000 })
    await shot('busy')
    await input.fill('One more after that')
    await input.press('Enter')
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''), { timeout: 20_000 })
      .toContain('One more after that')
    await expect(card.getByTestId('card-composer-hint')).toHaveCount(0, { timeout: 15_000 })

    // Esc lets go of the keys.
    await input.focus()
    await input.press('Escape')
    await expect(input).not.toBeFocused()

    // The card kept its place while its composer had the keys, and no card was remounted.
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid=conductor-session]')]
          .filter((el) => !(el as unknown as { __kept?: boolean }).__kept)
          .map((el) => el.getAttribute('data-chat'))
      )
    ).toEqual([])
    await shot('after')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
