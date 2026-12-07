import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  rmSync
} from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * The message box's gaps to the edges of the pane it sits in ("left and bottom padding should be
 * the same!", 2026-12-07), on a CLONE of the user's real stores (COVE_PERF_DATA). An opened agent
 * in the Conductor, Main's box beside it, and a plain chat: wide and narrow windows, light and
 * dark, with and without the "Running in background" strip and a permission request. Logs
 * `GAPS <where> left/right/bottom` for every box on screen and saves windows and crops to
 * PAD_SHOTS. COVE_APP_OUT for an old build ("before"); PAD_CHECK=0 skips the equal-gaps assertion.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PAD_SHOTS
const TAG = process.env.PAD_TAG ?? 'after'
const PROJECT = process.env.PAD_PROJECT ?? 'wepush'
const CHECK = process.env.PAD_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let started = false, phase = '', live = new Map(), n = 0
process.stdin.on('data', () => {
  if (started) return
  started = true
  out({ type: 'system', subtype: 'init', session_id: 'e2e-pad-' + process.pid, model: 'x', tools: [] })
  out({ type: 'assistant', message: { id: 'm0', role: 'assistant', content: [{ type: 'text', text: 'Picking it back up.' }] } })
})
setInterval(() => {
  if (!started) return
  let next = ''
  try { next = fs.readFileSync(process.env.PAD_PHASE, 'utf8').trim() } catch {}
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
    out({ type: 'assistant', message: { id: 'm-' + (++n), role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'Bash', input: { command: 'sleep 600', description: w.desc, run_in_background: true } }] } })
    out({ type: 'system', subtype: 'task_started', task_id: w.id, tool_use_id: tool, task_type: 'local_bash', description: w.desc })
  }
  out({ type: 'system', subtype: 'background_tasks_changed', tasks: want.map((w) => ({ task_id: w.id, task_type: 'local_bash', description: w.desc })) })
}, 100)
setTimeout(() => process.exit(0), 600_000)
`

const theme = (page: Page, dark: boolean): Promise<void> =>
  page.evaluate((d) => {
    const t = d ? 'dark' : 'light'
    localStorage.setItem('cove.theme', t)
    window.cove.setTheme?.(t)
    document.documentElement.setAttribute('data-theme', t)
  }, dark)

type Gap = { where: string; left: number; right: number; bottom: number; pane: string }

/** Every message box on screen: its gaps to the rounded pane it sits in. */
const gaps = (page: Page): Promise<Gap[]> =>
  page.evaluate(() => {
    const res: Gap[] = []
    for (const input of document.querySelectorAll<HTMLElement>('.easy-input')) {
      const r = input.getBoundingClientRect()
      if (r.width < 20 || r.height < 10) continue
      // The pane: the nearest ancestor drawn as a rounded box (a radius and a fill or border).
      let pane: HTMLElement | null = input.parentElement
      while (pane) {
        const cs = getComputedStyle(pane)
        const round =
          parseFloat(cs.borderTopLeftRadius) >= 6 || parseFloat(cs.borderBottomLeftRadius) >= 6
        if (
          round &&
          !pane.classList.contains('easy-input-box') &&
          pane.getBoundingClientRect().width > r.width + 8
        )
          break
        pane = pane.parentElement
      }
      if (!pane) continue
      // A plain chat beside a page has no rounded pane of its own: its column is the chat.
      const chat = input.closest<HTMLElement>('.easy-chat')
      if (chat && pane.getBoundingClientRect().width > chat.getBoundingClientRect().width + 20)
        pane = chat
      const p = pane.getBoundingClientRect()
      const cs = getComputedStyle(pane)
      const bl = parseFloat(cs.borderLeftWidth) || 0
      const br = parseFloat(cs.borderRightWidth) || 0
      const bb = parseFloat(cs.borderBottomWidth) || 0
      const where = input.closest('[data-testid=agent-docked-chat]')
        ? 'opened-agent'
        : input.closest('.cd-main, [data-conductor-main], .conductor-main')
          ? 'conductor-main'
          : (input.closest('.easy-chat')?.parentElement?.className ?? '?').toString().slice(0, 40)
      // Right: from the row's last control (send / stop) to the pane. Bottom: to the pane, or to
      // the row's own bottom when a strip ("Running in background") sits below the row.
      const row = input.closest<HTMLElement>('.easy-input-row')!
      const rr = row.getBoundingClientRect()
      const lastRight = Math.max(
        r.right,
        ...[...row.querySelectorAll<HTMLElement>('button, .easy-input-box')]
          .filter((b) => b.offsetParent && b.getBoundingClientRect().width > 0)
          .map((b) => b.getBoundingClientRect().right)
      )
      const below = p.bottom - bb - rr.bottom > 2 ? rr.bottom : p.bottom - bb
      void bb
      res.push({
        where,
        left: Math.round((r.left - p.left - bl) * 10) / 10,
        right: Math.round((p.right - br - lastRight) * 10) / 10,
        bottom: Math.round((below - r.bottom) * 10) / 10,
        pane: `${pane.className.toString().slice(0, 50)} ${Math.round(p.width)}x${Math.round(p.height)}`
      })
    }
    return res
  })

function quietEntry(out: string): string {
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and PAD_SHOTS')

test('real data: the message box sits as far from the left and right as from the bottom', async () => {
  test.setTimeout(600_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-pad-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = join(fake, 'data')
  mkdirSync(data)
  for (const name of ['cove.db', 'transcripts.sqlite'])
    for (const ext of ['', '-wal', '-shm'])
      if (existsSync(join(DATA!, name + ext)))
        execFileSync('/bin/cp', ['-c', join(DATA!, name + ext), join(data, name + ext)])
  const phase = join(fake, 'phase')
  writeFileSync(phase, '[]')
  const urlFile = join(fake, 'mcp-url.txt')
  mkdirSync(OUT!, { recursive: true })
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', quietEntry(APP_OUT)],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      PAD_PHASE: phase,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const all: string[] = []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.theme', 'light')
    })
    const size = (w: number, h = 900): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
        [w, h]
      )
    await size(1440)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const mcp = readFileSync(urlFile, 'utf8')

    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return {
        ws: w.id,
        count: live.length,
        quiet: live
          .filter((s) => s.state !== 'needs-you' && s.state !== 'working')
          .map((s) => s.chatId)
      }
    }, PROJECT)
    console.log('REAL DATA', JSON.stringify({ project: PROJECT, open: info.count }))
    expect(info.count).toBeGreaterThanOrEqual(10)
    const [running, asking] = info.quiet
    await page.evaluate(([id]) => void window.cove.conductorSend(id, 'Keep going.'), [running])

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await expect(panel.locator(`.cr[data-chat="${running}"].working`)).toHaveCount(1, {
      timeout: 30_000
    })
    await panel.locator(`.cr[data-chat="${running}"] .cr-open`).click()
    await expect(
      page.locator(`[data-testid=conductor-inspector][data-chat="${running}"]`)
    ).toBeVisible()
    await page.waitForTimeout(900)

    const record = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(page, dark)
        await page.mouse.move(5, 5)
        await page.waitForTimeout(400)
        const t = dark ? 'dark' : 'light'
        const g = await gaps(page)
        for (const x of g) {
          const line = `GAPS ${TAG} ${name} ${t} ${x.where}: left ${x.left} right ${x.right} bottom ${x.bottom} (${x.pane})`
          console.log(line)
          all.push(line)
          if (CHECK) {
            expect(Math.abs(x.left - x.bottom), line).toBeLessThanOrEqual(1)
            expect(Math.abs(x.right - x.bottom), line).toBeLessThanOrEqual(1)
          }
        }
        await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${t}.png`) })
        // The opened agent's bottom-left corner, as in the person's crop.
        const box = page.locator('[data-testid=agent-docked-chat] .easy-input').last()
        if (await box.isVisible().catch(() => false)) {
          const b = (await box.boundingBox())!
          await page.screenshot({
            path: join(OUT!, `${TAG}-${name}-corner-${t}.png`),
            clip: { x: Math.max(0, b.x - 40), y: b.y - 30, width: 220, height: b.height + 70 }
          })
        }
      }
      await theme(page, false)
    }

    // 1. Wide window, nothing running in the background.
    await record('wide')
    // 2. "Running in background" strip shown.
    writeFileSync(
      phase,
      JSON.stringify([
        { id: 'b1', desc: 'Run the e2e suite' },
        { id: 'b2', desc: 'Watch CI' }
      ])
    )
    await expect(
      page.locator('[data-testid=agent-docked-chat]').getByText('Running in background')
    ).toBeVisible({
      timeout: 15_000
    })
    await record('wide-bg')
    // 3. A permission request (the strip above Main's box, the card in the chat).
    void fetch(`${mcp}?ws=${info.ws}&chat=${asking}`, {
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
          arguments: { tool_name: 'Bash', input: { command: 'npm run build' } }
        }
      })
    })
      .then((r) => r.text())
      .catch(() => undefined)
    await page.waitForTimeout(2500)
    await record('wide-bg-approval')
    // 4. Narrow window.
    await size(1000)
    await page.waitForTimeout(900)
    await record('narrow-bg-approval')
    writeFileSync(phase, '[]')
    await page.waitForTimeout(1500)
    await record('narrow')
    // 5. A plain chat outside the Conductor.
    await size(1440)
    await page.getByRole('tab', { name: 'Activity' }).click()
    await page.waitForTimeout(600)
    const plain = page.locator('.sidebar .activity-row').first()
    if (await plain.isVisible().catch(() => false)) {
      await plain.click()
      await page.waitForTimeout(1200)
      await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(0)
      await record('plain-chat')
    }
  } finally {
    writeFileSync(join(OUT!, `${TAG}-gaps.txt`), all.join('\n') + '\n')
    await app.close()
    rmSync(fake, { recursive: true, force: true })
  }
})
