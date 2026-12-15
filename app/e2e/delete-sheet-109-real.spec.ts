import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The delete sheet of one agent whose folder the app "could not save safely" (2026-12-15, wepush
 * #109 "Discovery apps store status": a copy of 18 repos holding fe-release, a worktree the agent
 * made of songpush-frontend, node_modules and all). The person: "if i want to delete something i
 * should let me delete". On a CLONE of the real stores (COVE_PERF_DATA, cloned with `cp -c`);
 * DEL_SHOTS=<folder> for the pictures, DEL_PROJECT / DEL_TICKET pick the agent (wepush / 109),
 * DEL_EXPECT=before + COVE_APP_OUT=<old build inside app/> records the old sheet without asserting.
 *
 * A test instance saves nothing (triage `write: false`) and COVE_E2E_BULK_READ only reads the real
 * folders; the Delete is undone inside its Undo window, so nothing of the person's is touched.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.DEL_SHOTS
const PROJECT = process.env.DEL_PROJECT ?? 'wepush'
const TICKET = Number(process.env.DEL_TICKET ?? 109)
const BEFORE = process.env.DEL_EXPECT === 'before'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and DEL_SHOTS')

/* eslint-disable @typescript-eslint/no-explicit-any */
test('real data: the delete sheet of an agent whose work is hard to save', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-del109-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-del109-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const outMain = join(APP_OUT, 'main')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(outMain, 'quiet.cjs'))
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(outMain, 'quiet.cjs')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_BULK_READ: '1',
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const tag = BEFORE ? 'before' : 'after'
  const shot = async (page: Page, name: string): Promise<void> => {
    for (const t of ['light', 'dark'] as const) {
      await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d), t)
      await page.waitForTimeout(600)
      await page.screenshot({ path: join(OUT!, `${tag}-${name}-${t}.png`) })
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    // The project may live in another workspace (Space): switch to it, as the person did.
    const space = execFileSync('sqlite3', [
      join(data, 'cove.db'),
      `SELECT spaceId FROM workspaces WHERE name = '${PROJECT.replace(/'/g, "''")}' LIMIT 1`
    ])
      .toString()
      .trim()
    if (space) await page.evaluate((id) => window.cove.spacesSwitch(id), space)
    if (space) {
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
    }
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    console.log('ROWS', JSON.stringify(await rows.allInnerTexts()))
    const row = rows.filter({ hasText: new RegExp(PROJECT, 'i') }).first()
    if (await row.count()) {
      await row
        .locator('.sidebar-conductor-name')
        .click({ timeout: 10_000 })
        .catch(() => undefined)
      await page.waitForTimeout(1500)
    }

    const target: any = await page.evaluate(
      async ({ proj, ticket }) => {
        const tree = await window.cove.storeTree()
        const all = tree.flatMap((g: any) => g.workspaces)
        const w = all.find((x: any) => x.name === proj)
        if (!w) return { names: all.map((x: any) => x.name) }
        const st = await window.cove.conductorGet(w.id)
        const s = st.sessions.find((x: any) => x.ticket === ticket)
        return s ? { ws: w.id, chatId: s.chatId, title: s.title, state: s.state } : null
      },
      { proj: PROJECT, ticket: TICKET }
    )
    console.log('TARGET', JSON.stringify(target))
    expect(target).toBeTruthy()

    // Its Delete, as the card's trash does it.
    const r = await page.evaluate(({ ws, id }) => window.cove.conductorDeleteOne(ws, id), {
      ws: target.ws,
      id: target.chatId
    })
    console.log('DELETE ONE', JSON.stringify(r))
    const sheet = page.getByTestId('bulk-confirm')
    await expect(sheet).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('bulk-checking')).toHaveCount(0, { timeout: 180_000 })
    await page.waitForTimeout(500)
    const del = page.getByTestId('bulk-delete')
    const facts = {
      text: (await sheet.locator('.bd-sorted').innerText()).replace(/\s+/g, ' ').trim(),
      count: await sheet.locator('.bd-count').innerText(),
      disabled: await del.isDisabled()
    }
    console.log('SHEET', JSON.stringify(facts))
    await shot(page, 'sheet')
    await page.getByTestId('bulk-details-toggle').click()
    const q = page.getByTestId('bulk-answer-show')
    if (await q.count()) await q.click()
    await shot(page, 'sheet-details')

    if (BEFORE) {
      await page.getByTestId('bulk-cancel').click()
      return
    }
    expect(facts.disabled).toBe(false)
    expect(facts.text).not.toMatch(/so it stays/)
    expect(facts.count).toMatch(/^1 to delete/)
    // Delete deletes: hidden with the Undo toast; undone here so the clone keeps it.
    await del.click()
    const toast = page.getByTestId('bulk-toast')
    await expect(toast).toContainText(/Deleting/, { timeout: 10_000 })
    await page.waitForTimeout(400)
    await shot(page, 'deleting-toast')
    await page.getByTestId('bulk-undo').click()
    await expect(toast).toContainText('Nothing was deleted', { timeout: 10_000 })
  } finally {
    await app.close()
  }
})
