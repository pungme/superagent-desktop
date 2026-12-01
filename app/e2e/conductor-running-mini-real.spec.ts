import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, copyFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * The mini "running" row on an agent's card (RunningMini.tsx, shared/running-mini.ts), on a COPY of
 * the user's real stores (COVE_PERF_DATA). One real agent (WD-79 #109 "Creators discovery" by
 * default, the card of the 2026-12-01 screenshot) is made to run by a stand-in claude that starts
 * 0, 1, 3, 4 (the screenshot's set) and 6 sub-agents / background tasks, one with a long name, and
 * then finishes them all. Pictures in wide and narrow columns, light and dark; a chip click opens
 * the agent with that sub-agent's pill open; the row is gone (and the card its old height) once
 * nothing runs. RUNMINI_SHOTS=<folder>; RUNMINI_BEFORE=1 (+ COVE_APP_OUT=out-before) only takes
 * the screenshot view on an old build. Launched through quiet-launch.cjs: no native dialogs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.RUNMINI_SHOTS
const PROJECT = process.env.RUNMINI_PROJECT ?? 'wepush'
const CHAT = process.env.RUNMINI_CHAT ?? 'c69eaae4-ef04-4622-91db-36b9ce7ac148'
const BEFORE = process.env.RUNMINI_BEFORE === '1'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

// The stand-in claude: a turn that keeps running a command, and whatever tasks the phase file lists.
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let started = false, phase = '', live = new Map(), n = 0
process.stdin.on('data', () => {
  if (started) return
  started = true
  out({ type: 'system', subtype: 'init', session_id: 'e2e-running-mini', model: 'x', tools: [] })
  out({ type: 'assistant', message: { id: 'm0', role: 'assistant', content: [{ type: 'text', text: 'Picking the discovery work back up.' }] } })
  out({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'fg-bash', name: 'Bash', input: { command: 'npm run build', description: 'Build the app' } }] } })
})
setInterval(() => {
  if (!started) return
  let next = ''
  try { next = fs.readFileSync(process.env.RUNMINI_PHASE, 'utf8').trim() } catch {}
  if (!next || next === phase) return
  phase = next
  const want = JSON.parse(phase)
  for (const [id, t] of live) if (!want.some((w) => w.id === id)) {
    out({ type: 'system', subtype: 'task_notification', task_id: id, tool_use_id: t.tool, status: 'completed' })
    live.delete(id)
  }
  for (const w of want) if (!live.has(w.id)) {
    const tool = 'tu-' + w.id
    live.set(w.id, { ...w, tool })
    const agent = w.type === 'local_agent'
    out({ type: 'assistant', message: { id: 'm-' + (++n), role: 'assistant', content: [{ type: 'tool_use', id: tool,
      name: agent ? 'Agent' : 'Bash',
      input: agent ? { description: w.desc, subagent_type: 'general-purpose', prompt: 'x', run_in_background: true }
                   : { command: 'sleep 600', description: w.desc, run_in_background: true } }] } })
    out({ type: 'system', subtype: 'task_started', task_id: w.id, tool_use_id: tool, task_type: w.type, description: w.desc })
  }
  out({ type: 'system', subtype: 'background_tasks_changed', tasks: want.map((w) => ({ task_id: w.id, task_type: w.type, description: w.desc })) })
}, 100)
setTimeout(() => process.exit(0), 600_000)
`

const T = (id: string, desc: string): { id: string; type: string; desc: string } => ({
  id,
  type: 'local_bash',
  desc
})
const A = (id: string, desc: string): { id: string; type: string; desc: string } => ({
  id,
  type: 'local_agent',
  desc
})
// The opened strip of the 2026-12-01 screenshot: one task and three sub-agents.
const SHOT = [
  T('rc2', 'Wait for rc2 to finish test deploy'),
  A('budget', 'Refuse join when budget short'),
  A('videos', 'Discovery profile: replace dead auto videos'),
  A('chat', 'Chat: inline content, fast send, online')
]
const PHASES: [string, { id: string; type: string; desc: string }[]][] = [
  ['0', []],
  ['1', SHOT.slice(0, 1)],
  ['3', SHOT.slice(0, 3)],
  ['4-screenshot', SHOT],
  [
    '6-long',
    [
      ...SHOT,
      A(
        'long',
        'Audit every creator discovery filter against the live API and write down each mismatch with a screenshot and the request that produced it'
      ),
      T('mon', 'Monitor the Ingenia test deploy log for errors')
    ]
  ]
]

function quietEntry(out: string): string {
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and RUNMINI_SHOTS')

test('real data: the mini running row on an agent card', async () => {
  test.setTimeout(600_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-runmini-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = join(fake, 'data')
  mkdirSync(data)
  // A clone of the copy (cove.db, transcripts.sqlite and any -wal / -shm): the real data is never touched.
  for (const name of ['cove.db', 'transcripts.sqlite'])
    for (const ext of ['', '-wal', '-shm'])
      if (existsSync(join(DATA!, name + ext)))
        execFileSync('/bin/cp', ['-c', join(DATA!, name + ext), join(data, name + ext)])
  const phase = join(fake, 'phase')
  writeFileSync(phase, '[]')
  mkdirSync(OUT!, { recursive: true })
  const app = await electron.launch({
    args: [quietEntry(APP_OUT)],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      RUNMINI_PHASE: phase,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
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
    const size = (w: number, h = 900): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
        [w, h]
      )
    await size(1440)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    const sessions = (): Promise<{ id: string; state: string; running: number }[]> =>
      page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        return st.sessions
          .filter((s) => s.status !== 'closed')
          .map((s) => ({
            id: s.chatId,
            state: String(s.state),
            running: ((s as { running?: unknown[] }).running ?? []).length
          }))
      }, PROJECT)
    const all = await sessions()
    const agentsTotal = Number(
      execFileSync(
        '/usr/bin/sqlite3',
        [join(data, 'cove.db'), 'select count(*) from chats where conductorParentId is not null'],
        { encoding: 'utf8' }
      ).trim()
    )
    console.log('REAL DATA', { agentsTotal, openInProject: all.length })
    expect(all.length).toBeGreaterThanOrEqual(10)
    expect(all.some((s) => s.id === CHAT)).toBe(true)

    await page.evaluate((id) => window.cove.conductorSend(id, 'continue'), CHAT)
    await expect
      .poll(async () => (await sessions()).find((s) => s.id === CHAT)?.state, { timeout: 30_000 })
      .toBe('working')
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = panel.locator(`[data-testid=conductor-session][data-chat="${CHAT}"]`)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()

    const shoot = async (name: string): Promise<void> => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.mouse.move(5, 450)
        await page.waitForTimeout(450)
        await card.scrollIntoViewIfNeeded()
        await page.screenshot({ path: join(OUT!, `${name}-${theme}.png`) })
        // The card with the list around it: opaque, the list's own background behind it.
        const box = (await card.boundingBox())!
        await page.screenshot({
          path: join(OUT!, `${name}-card-${theme}.png`),
          clip: { x: box.x - 24, y: box.y - 14, width: box.width + 36, height: box.height + 28 }
        })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    const setPhase = async (items: { id: string }[]): Promise<void> => {
      writeFileSync(phase, JSON.stringify(items))
      // An old build publishes no list: give the events a moment instead.
      if (BEFORE) return void (await page.waitForTimeout(2500))
      await expect
        .poll(async () => (await sessions()).find((s) => s.id === CHAT)?.running ?? 0, {
          timeout: 15_000
        })
        .toBe(items.length)
    }

    if (BEFORE) {
      await setPhase(SHOT)
      await page.waitForTimeout(800)
      await shoot('before-screenshot-view-1440')
      return
    }

    const heights: Record<string, number> = {}
    for (const width of [1920, 1440, 1040]) {
      await size(width)
      await page.waitForTimeout(600)
      for (const [name, items] of PHASES) {
        await setPhase(items)
        await page.waitForTimeout(500)
        const compactCard = /cr-compact/.test((await card.getAttribute('class')) ?? '')
        if (compactCard) {
          // A narrow window shows compact one-line cards: only the tiny count.
          await expect(card.getByTestId('running-mini-chip')).toHaveCount(0)
          if (items.length)
            await expect(card.getByTestId('running-mini-count')).toHaveText(String(items.length))
          else await expect(card.getByTestId('running-mini-count')).toHaveCount(0)
        } else {
          // Visible chips and the visible "+N" account for every item, at most three chips.
          const seen = await card.evaluate((el) => {
            const vis = (x: Element): boolean => (x as HTMLElement).offsetParent !== null
            const chips = [...el.querySelectorAll('.rm-chip')].filter(vis).length
            const more = [...el.querySelectorAll('.rm-more')].filter(vis)
            return {
              chips,
              more: more.length ? Number(more[0].textContent!.slice(1)) : 0,
              n: more.length
            }
          })
          console.log('ROW', width, name, JSON.stringify(seen))
          expect(seen.n).toBeLessThanOrEqual(1)
          expect(seen.chips).toBeLessThanOrEqual(3)
          expect(seen.chips + seen.more).toBe(items.length)
        }
        // The grey "N agents working" chip is gone for good.
        await expect(card.getByText(/agents? working/)).toHaveCount(0)
        heights[`${width}-${name}`] = (await card.boundingBox())!.height
        // Every chip stays inside the card, cut with an ellipsis, never wrapping a second line.
        const fit = await card.evaluate((el) => {
          const c = el.getBoundingClientRect()
          const row = el.querySelector('.rm-row')?.getBoundingClientRect()
          return {
            inside: [...el.querySelectorAll('.rm-chip, .rm-more')].every(
              (x) => x.getBoundingClientRect().right <= c.right + 0.5
            ),
            rowH: row ? Math.round(row.height) : 0
          }
        })
        expect(fit.inside).toBe(true)
        if (items.length) expect(fit.rowH).toBeLessThanOrEqual(24)
        await shoot(`after-${name}-${width}`)
      }
      // A name cut on the chip is whole in the tooltip.
      const tip = card.locator('.rm-chip, .rm-count').first()
      await expect(tip).toHaveAttribute('title', /Refuse join when budget short/)
      // Everything finished: the row folds away and the card is its old height again.
      await setPhase([])
      await expect(card.getByTestId('running-mini')).toHaveCount(0, { timeout: 5000 })
      await expect(card.getByTestId('running-mini-count')).toHaveCount(0)
      const h = (await card.boundingBox())!.height
      expect(Math.abs(h - heights[`${width}-0`])).toBeLessThan(1)
      await shoot(`after-finished-${width}`)
    }
    console.log('HEIGHTS', JSON.stringify(heights))

    // The screenshot's exact view (1440 wide, its four running), then a chip click.
    await size(1440)
    await setPhase(SHOT)
    await page.waitForTimeout(600)
    await shoot('after-screenshot-view-1440')
    // RUNMINI_DUMP=<file>: the project's agents as the phone gets them ({"w-site": [...]}), for the
    // iOS harness's CONDUCTOR_STATES (the Mac's `conductor.get` sends the same sessions).
    if (process.env.RUNMINI_DUMP) {
      const dump = await page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        return (await window.cove.conductorGet(w.id))!.sessions
      }, PROJECT)
      writeFileSync(process.env.RUNMINI_DUMP, JSON.stringify({ 'w-site': dump }))
    }
    await card.locator('.rm-chip').filter({ hasText: 'Refuse join' }).click()
    const inspector = page.locator(`[data-testid=conductor-inspector][data-chat="${CHAT}"]`)
    await expect(inspector).toBeVisible()
    // The opened agent's own strip names the same work (main's list for what started before it opened).
    await expect(page.locator('.easy-runs:visible')).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('[data-testid=subagent-pill]:visible')).toHaveCount(3)
    const menu = page.locator('[data-testid=subagent-menu]:visible')
    const focused = await menu
      .first()
      .waitFor({ timeout: 6000 })
      .then(() => true)
      .catch(() => false)
    console.log('CHIP CLICK', focused ? 'opened the sub-agent pill' : 'opened the agent only')
    expect(focused).toBe(true)
    await expect(menu.first()).toContainText('Refuse join when budget short')
    await page.waitForTimeout(500)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(350)
      await page.screenshot({ path: join(OUT!, `after-chip-click-${theme}.png`) })
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    await page.getByRole('button', { name: 'Back to all agents', exact: true }).click()

    // The compact column (a pane open beside Main): one-line rows show only the count.
    const todos = page.getByRole('button', { name: 'To-dos', exact: true }).first()
    if (await todos.isVisible().catch(() => false)) {
      await todos.click()
      const compact = page.getByTestId('conductor-compact')
      if (await compact.isVisible({ timeout: 5000 }).catch(() => false)) {
        const row = compact.locator(`[data-testid=conductor-session][data-chat="${CHAT}"]`)
        await row.scrollIntoViewIfNeeded()
        await expect(row.getByTestId('running-mini-count')).toHaveText('4')
        await expect(row.getByTestId('running-mini-chip')).toHaveCount(0)
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          await page.waitForTimeout(350)
          await page.screenshot({ path: join(OUT!, `after-compact-count-${theme}.png`) })
        }
      } else console.log('COMPACT not shown')
    }
  } finally {
    await app.close()
  }
})
