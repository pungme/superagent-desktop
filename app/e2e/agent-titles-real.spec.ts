import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync, readFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Placeholder titles are replaced by Superagent itself (2026-12-07, "sometimes the agent still not
 * renaming the agent name": wepush's "WD-470 Check ticket" after 32 messages). On a COPY of the
 * person's real stores (COVE_PERF_DATA, cloned again here with cp -c): the wepush Conductor's
 * "Check ticket" agents (WD-470 open; WD-451 and WD-457 reopened in the copy) get real titles from
 * their brief and report through the startup sweep (`retitleSweep`, sped up with
 * COVE_E2E_RETITLE_MS), with the ticket key kept in front. One of them is marked as named by the
 * person in the copy and keeps its title; every other agent of every project keeps its title.
 * A stand-in `claude` answers the one-shot title request and records each prompt.
 *
 * TITLES_SHOTS=<folder> saves the wepush agents list, light and dark. TITLES_BEFORE=1 takes the
 * same pictures with no sweep (the old behaviour) and checks nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TITLES_SHOTS
const BEFORE = !!process.env.TITLES_BEFORE
const PROJECT = 'wepush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const path = require('path')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) {
  let input = ''
  process.stdin.on('data', (c) => { input += c })
  process.stdin.on('end', () => {
    fs.appendFileSync(path.join(__dirname, 'prompts.log'), JSON.stringify(input) + '\\n')
    // A real model would read the brief and the report; this one knows the three tickets.
    const t = /WD-470/.test(input) ? 'Waiting time in creator review'
      : /WD-451/.test(input) ? 'Creator payout cause via admin API'
      : /WD-457/.test(input) ? 'Portal fix live on portal.wepush.com'
      : 'Header'
    console.log(t)
    process.exit(0)
  })
  return
}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-t', model: 'claude-opus-5-5', tools: [] })
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and TITLES_SHOTS')

test("real data: WD-470-style placeholder titles get real ones, the person's and good ones stay", async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-titles-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-titles-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  const sql = (s: string): string => execFileSync('/usr/bin/sqlite3', [db, s]).toString().trim()
  const ws = sql(`SELECT id FROM workspaces WHERE name = '${PROJECT}'`)
  const idOf = (key: string): string =>
    sql(
      `SELECT id FROM chats WHERE workspaceId = '${ws}' AND conductorParentId IS NOT NULL AND title LIKE '${key} %'`
    )
  const wd470 = idOf('WD-470')
  const wd451 = idOf('WD-451')
  const wd457 = idOf('WD-457')
  expect(wd470 && wd451 && wd457).toBeTruthy()
  // Three "Check ticket" cards side by side: the closed two reopened in the copy.
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE id IN ('${wd451}', '${wd457}')`)
  // WD-457's title is the person's own in this run: Superagent never renames it.
  sql(`INSERT OR REPLACE INTO kv (key, value) VALUES ('agentTitle.by:${wd457}', 'person')`)
  const before = new Map(
    sql(
      `SELECT id || char(9) || coalesce(title, '') FROM chats WHERE conductorParentId IS NOT NULL`
    )
      .split('\n')
      .map((l) => l.split('\t') as [string, string])
  )

  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      ...(BEFORE ? {} : { COVE_E2E_RETITLE_MS: '4000' }),
      NODE_ENV: 'production'
    }
  })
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

    const titles = (): Promise<Record<string, string>> =>
      page.evaluate(async () => {
        const tree = await window.cove.storeTree()
        const out: Record<string, string> = {}
        for (const w of tree.flatMap((g) => g.workspaces)) {
          const st = await window.cove.conductorGet(w.id)
          for (const s of st?.sessions ?? []) out[s.chatId] = s.title
        }
        return out
      })

    if (!BEFORE) {
      await expect
        .poll(async () => (await titles())[wd470], { timeout: 90_000 })
        .toBe('WD-470 Waiting time in creator review')
      await expect
        .poll(async () => (await titles())[wd451], { timeout: 30_000 })
        .toBe('WD-451 Creator payout cause via admin API')
      const now = await titles()
      // The person's title stays, however vague.
      expect(now[wd457]).toBe('WD-457 Check ticket')
      // Nothing else changed, in any project.
      const changed = Object.entries(now).filter(
        ([id, t]) => before.has(id) && before.get(id) !== t && id !== wd470 && id !== wd451
      )
      expect(changed).toEqual([])
      // The namer read the brief and the agent's own report.
      const prompts = readFileSync(join(fake, 'prompts.log'), 'utf8')
      expect(prompts).toContain('can you check WD-470?')
      expect(prompts).toContain('No auto approval')
      // No placeholder left among the open agents of any project but the person's.
      const left = Object.entries(now).filter(([id, t]) => /Check ticket/.test(t) && id !== wd457)
      expect(left).toEqual([])
      console.log(
        'TITLES',
        JSON.stringify({
          wd470: now[wd470],
          wd451: now[wd451],
          wd457: now[wd457],
          agents: Object.keys(now).length
        })
      )
    }

    // The wepush agents list, narrowed to the WD-4xx tickets, light and dark.
    mkdirSync(OUT!, { recursive: true })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await page.waitForTimeout(2500)
    const tag = BEFORE ? 'before' : 'after'
    const shots = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.mouse.move(5, 5)
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(OUT!, `${name}-${tag}-${dark ? 'dark' : 'light'}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    await shots('wepush-list')
    await panel.getByPlaceholder('Search agents, #142 or WD-299').fill('WD-4')
    await page.waitForTimeout(800)
    await shots('wepush-wd4')
    // The agents column alone, WD-47x: WD-470 (renamed) beside WD-457 (the person's title, kept).
    await panel.getByPlaceholder('Search agents, #142 or WD-299').fill('WD-47')
    await page.waitForTimeout(800)
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.mouse.move(5, 5)
      await page.waitForTimeout(500)
      await panel.screenshot({
        path: join(OUT!, `wepush-wd47-panel-${tag}-${dark ? 'dark' : 'light'}.png`)
      })
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    if (!BEFORE) {
      const shown = await panel.locator('.cr-title').allTextContents()
      expect(shown.join(' | ')).toContain('Waiting time in creator review')
      expect(shown.join(' | ')).not.toMatch(/WD-470\s*Check ticket/)
    }
  } finally {
    await app.close().catch(() => undefined)
  }
})
