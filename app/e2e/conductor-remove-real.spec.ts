import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Removing a Conductor, on a COPY of the person's real stores (COVE_PERF_DATA, cloned per run).
 * REMOVE_SHOTS=<folder> saves the window at 2x, light and dark: the sidebar card's menu, the
 * Conductor view's header menu, the confirm sheet listing the running agents, the Undo toast and the
 * sidebar without it, Settings → Conductor, ⌘K. REMOVE_PROJECT picks the project (default: the one
 * with the most agents).
 *
 * What it proves, with a stand-in claude that writes a heartbeat file per process: two of the
 * project's agents are working; Main is working too; Remove stops Main's process and leaves the two
 * agents' processes running (heartbeats still moving); the card leaves the sidebar, the project and
 * every chat stay; Undo brings back the same Main and agents; a fresh Conductor after a removal gets
 * a new Main while the old one stays as "Earlier Conductor (…)" and is never offered as an agent.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.REMOVE_SHOTS
const PICK = process.env.REMOVE_PROJECT
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and REMOVE_SHOTS')

const fakeClaude = (beats: string): string => `#!${process.execPath}
const fs = require('fs')
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] }) + '\\n')
let beating = null
process.stdin.on('data', (d) => {
  fs.appendFileSync(${JSON.stringify(beats)} + '/' + process.pid + '.in', String(d))
  // A turn that never ends: this agent stays working, and says so every 300 ms.
  if (!beating) beating = setInterval(() => fs.writeFileSync(${JSON.stringify(beats)} + '/' + process.pid + '.beat', String(Date.now())), 300)
})
setInterval(() => {}, 1000)
`

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('real data: remove a Conductor with running agents, then undo', async () => {
  test.setTimeout(420_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-rc-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-rc-fake-'))
  const beats = mkdtempSync(join(tmpdir(), 'cove-rc-beats-'))
  writeFileSync(join(fake, 'claude'), fakeClaude(beats))
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  mkdirSync(OUT!, { recursive: true })
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  /** pid → the text it was sent, for every stand-in that got a message. */
  const fed = (): Map<number, string> =>
    new Map(
      readdirSync(beats)
        .filter((f) => f.endsWith('.in'))
        .map((f) => [Number(f.slice(0, -3)), readFileSync(join(beats, f), 'utf8')])
    )
  const beatOf = (pid: number): number => {
    const f = join(beats, `${pid}.beat`)
    return existsSync(f) ? Number(readFileSync(f, 'utf8')) : 0
  }
  const shot = async (page: Page, name: string): Promise<void> => {
    for (const dark of [false, true]) {
      // The app's own switch (the page and macOS's appearance, which the see-through sidebar
      // follows), and the backdrop a window has behind the sidebar (none in a quiet run).
      await page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        window.cove.setTheme?.(d ? 'dark' : 'light')
      }, dark)
      const style = await page.addStyleTag({
        content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
      })
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      await style.evaluate((el) => el.remove())
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light')
      window.cove.setTheme?.('light')
    })
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1440, 900)
      w.webContents.setZoomFactor(1)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(3000)

    const before = await page.evaluate(async () => {
      const ov = await window.cove.conductorOverview()
      return ov.map((o) => ({
        ws: o.workspaceId,
        name: o.name,
        total: o.total,
        main: o.mainChatId
      }))
    })
    console.log('CONDUCTORS', before.length, before.map((b) => `${b.name}:${b.total}`).join(', '))
    expect(before.length).toBeGreaterThanOrEqual(2)
    const target = PICK
      ? before.find((b) => b.name === PICK)!
      : [...before].sort((a, b) => b.total - a.total)[0]
    console.log('TARGET', target.name, target.total, 'agents')

    // Two of its agents start working (the stand-in never ends their turn).
    const runningIds = await page.evaluate(async (ws) => {
      const st = await window.cove.conductorGet(ws)
      const picks = (st?.sessions ?? [])
        .filter((s) => s.status !== 'closed' && s.state !== 'needs-you')
        .slice(0, 2)
      const out: string[] = []
      for (const s of picks) {
        const r = await window.cove.conductorSend(s.chatId, `Carry on with ${s.title}, please.`)
        if (r.ok) out.push(s.chatId)
      }
      return out
    }, target.ws)
    expect(runningIds.length).toBe(2)
    // Processes are told apart by what they were sent (a restart-resume on the copy starts others).
    const pidsSent = (text: string): number[] =>
      [...fed()].filter(([, t]) => t.includes(text)).map(([p]) => p)
    await expect.poll(() => pidsSent('Carry on with').length, { timeout: 30_000 }).toBe(2)
    const agentPids = pidsSent('Carry on with')

    // Open the Conductor and make Main work too, through its own message box.
    await rows.filter({ hasText: target.name }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid="crumb-conductor"]:visible')).toBeVisible({
      timeout: 30_000
    })
    const box = page.locator('[data-conductor-main] textarea.easy-input:visible').first()
    await box.click()
    await box.fill('Status, please.')
    await box.press('Enter')
    await expect.poll(() => pidsSent('Status, please.').length, { timeout: 30_000 }).toBe(1)
    const mainPid = pidsSent('Status, please.')[0]
    console.log('PIDS agents', agentPids, 'main', mainPid)
    await page.waitForTimeout(1500)

    // The sheet lists the running agents: wait for the cards to say Working.
    await expect
      .poll(
        () =>
          page.evaluate(
            async (ws) => (await window.cove.conductorRemovePreview(ws))?.running.length ?? 0,
            target.ws
          ),
        { timeout: 30_000 }
      )
      .toBeGreaterThanOrEqual(2)

    // REMOVE_DUMP=<file>: the project's agents as the phone gets them, with these running
    // ({"w-site": [...]}), for the iOS harness's CONDUCTOR_STATES (RemoveConductorUITests).
    if (process.env.REMOVE_DUMP) {
      const sessions = await page.evaluate(
        async (ws) => (await window.cove.conductorGet(ws))!.sessions,
        target.ws
      )
      writeFileSync(process.env.REMOVE_DUMP, JSON.stringify({ 'w-site': sessions }))
    }

    // 1. The Conductor view's header menu.
    const crumb = page.locator('[data-testid="crumb-conductor"]:visible')
    await crumb.click()
    const headMenu = page.locator('.ctx-menu').first()
    await expect(headMenu).toBeVisible()
    // Under its button, not wherever the pointer happens to be on the screen.
    const cb = (await crumb.boundingBox())!
    const mb = (await headMenu.boundingBox())!
    console.log('HEADER MENU', JSON.stringify({ crumb: cb, menu: mb }))
    expect(Math.abs(mb.y - (cb.y + cb.height))).toBeLessThan(24)
    expect(Math.abs(mb.x - cb.x)).toBeLessThan(40)
    await shot(page, '1-header-menu')
    await page.keyboard.press('Escape')

    // 2. The sidebar card: ⋯ on hover, right-click menu.
    const card = rows.filter({ hasText: target.name }).first()
    await card.hover()
    await expect(card.getByTestId('sidebar-conductor-more')).toBeVisible()
    await card.click({ button: 'right', position: { x: 120, y: 14 } })
    const menu = page.locator('.ctx-menu, [role="menu"]').first()
    await expect(menu.getByText('Remove Conductor…')).toBeVisible()
    await shot(page, '2-card-menu')
    await menu.getByText('Remove Conductor…').click()

    // 3. The sheet: project, what stops/stays, the two running agents.
    const sheet = page.getByTestId('remove-conductor')
    await expect(sheet).toBeVisible()
    await expect(sheet).toContainText(`Remove the Conductor from ${target.name}?`)
    await expect(page.getByTestId('remove-conductor-running')).toContainText(
      'working and will keep going'
    )
    await shot(page, '3-sheet')
    // Esc cancels: nothing changes.
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    expect(await page.evaluate(async () => (await window.cove.conductorOverview()).length)).toBe(
      before.length
    )

    // 4. Remove it.
    const fedBeforeRemove = new Set(fed().keys())
    await card.click({ button: 'right', position: { x: 120, y: 14 } })
    await page.locator('.ctx-menu, [role="menu"]').first().getByText('Remove Conductor…').click()
    await page.getByTestId('remove-conductor-confirm').click()
    await expect(page.getByTestId('remove-conductor-toast')).toBeVisible()
    await expect(rows).toHaveCount(before.length - 1)
    await shot(page, '4-removed-toast')

    await page.waitForTimeout(1500)
    if (process.env.REMOVE_DEBUG) {
      for (const [pid, t] of fed()) console.log('FED', pid, JSON.stringify(t.slice(0, 160)))
      for (const f of readdirSync(data).filter((x) => x.endsWith('.log')))
        console.log(
          'LOG',
          f,
          readFileSync(join(data, f), 'utf8')
            .split('\n')
            .filter((l) => /stop|conductor-remove|start/.test(l))
            .slice(-20)
            .join('\n')
        )
    }
    // Main's process stopped; the agents' processes keep going (their heartbeats move on).
    await expect.poll(() => alive(mainPid), { timeout: 15_000 }).toBe(false)
    // It went quietly: no crash notice, and nothing was sent to it again (no "carry on").
    await page.waitForTimeout(2500)
    await expect(page.getByText('ended in the middle of a reply')).toHaveCount(0)
    expect(pidsSent('Status, please.')).toEqual([mainPid])
    // No process got a message after the removal (a models probe at start-up is not a message).
    const newly = [...fed()]
      // The copy's own restart-resume (chats mid-turn when it was taken, 8 s apart) is start-up's.
      .filter(
        ([p, t]) =>
          !fedBeforeRemove.has(p) &&
          t.includes('"type":"user"') &&
          !t.includes('Superagent restarted while you were working')
      )
      .map(([p, t]) => `${p}: ${t.slice(0, 200)}`)
    expect(newly).toEqual([])
    const b1 = agentPids.map(beatOf)
    await page.waitForTimeout(2000)
    const b2 = agentPids.map(beatOf)
    for (const [i, pid] of agentPids.entries()) {
      expect(alive(pid), `agent ${pid} still runs`).toBe(true)
      expect(b2[i]).toBeGreaterThan(b1[i])
    }
    // The project and every chat stay; the old Main reads as an earlier Conductor.
    const after = await page.evaluate(
      async ([ws, main]) => {
        const chats = await window.cove.chatList(ws)
        return {
          n: chats.length,
          main: chats.find((c) => c.id === main)?.title ?? null,
          conductor: await window.cove.conductorMainId(ws),
          tree: (await window.cove.storeTree())
            .flatMap((g) => g.workspaces)
            .some((w) => w.id === ws)
        }
      },
      [target.ws, target.main]
    )
    console.log('AFTER', JSON.stringify(after))
    expect(after.conductor).toBeNull()
    expect(after.tree).toBe(true)
    expect(after.main).toMatch(/^Earlier Conductor \(/)

    // 5. Undo: the same Main and its agents.
    await page.getByTestId('remove-conductor-undo').click()
    await expect(rows).toHaveCount(before.length)
    const back = await page.evaluate(async (ws) => {
      const st = await window.cove.conductorGet(ws)
      return { main: st?.chatId, n: st?.sessions.length ?? 0 }
    }, target.ws)
    expect(back.main).toBe(target.main)
    expect(back.n).toBeGreaterThanOrEqual(target.total)
    for (const pid of agentPids) expect(alive(pid)).toBe(true)
    await page.waitForTimeout(1200)
    await shot(page, '5-undone')

    // 6. Settings → Conductor lists every Conductor as a rail; the picked one has Open and a ⋯ menu holding Remove Conductor from ….
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('cove:open-settings', { detail: { section: 'conductor' } })
      )
    )
    await page.getByTestId('conductor-picker').click()
    await expect(page.getByTestId('conductor-projects')).toBeVisible()
    await expect(page.locator('.cprj-row')).toHaveCount(before.length)
    await expect(page.getByTestId('conductor-projects-more')).toHaveCount(1)
    await shot(page, '6-settings')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)

    // 7. ⌘K finds it.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
    })
    await page.getByPlaceholder('Search projects, chats, and commands…').fill('remove conductor')
    await expect(page.getByText('Remove Conductor').first()).toBeVisible()
    await page.waitForTimeout(300)
    await shot(page, '7-palette')
    await page.keyboard.press('Escape')

    // 8. Starting again after a removal: a fresh Main; the old one stays, never offered as an agent.
    const fresh = await page.evaluate(
      async ([ws, oldMain]) => {
        await window.cove.conductorRemove(ws)
        const former = await window.cove.conductorFormerMains(ws)
        const st = await window.cove.conductorEnable(ws, [oldMain])
        const late = await window.cove.conductorRestore(ws)
        const chats = await window.cove.chatList(ws)
        return {
          former,
          newMain: st?.chatId,
          oldAsAgent: !!st?.sessions.some((s) => s.chatId === oldMain),
          oldTitle: chats.find((c) => c.id === oldMain)?.title ?? null,
          late
        }
      },
      [target.ws, target.main]
    )
    console.log('FRESH', JSON.stringify(fresh))
    expect(fresh.former).toContain(target.main)
    expect(fresh.newMain).not.toBe(target.main)
    expect(fresh.oldAsAgent).toBe(false)
    expect(fresh.oldTitle).toMatch(/^Earlier Conductor \(/)
    expect(fresh.late).toBe(false)
  } finally {
    await app.close().catch(() => undefined)
    rmSync(data, { recursive: true, force: true })
    rmSync(fake, { recursive: true, force: true })
    rmSync(beats, { recursive: true, force: true })
  }
})
