import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Switching workspaces (the switcher at the top of the sidebar) on a CLONE of the real stores.
 *
 *   PERF=1 COVE_PERF_DATA=<folder with copies of cove.db and transcripts.sqlite> \
 *     npx playwright test e2e/perf/workspace-switch-perf.spec.ts
 *
 * Needs two workspaces with a Conductor in each (the person's: Default with opencrew, superagent…,
 * WePush with wepush). WSW_A / WSW_B name the projects (default: the biggest Conductor of each).
 * Opens a Conductor in each workspace, then switches between them WSW_RUNS times (default 12)
 * waiting for each, then WSW_BURST times (default 20) as fast as the menu allows, and reports per
 * switch: paint, long tasks, React commits and components run, chat views unmounted, `agent:stop`
 * sent to main, the renderer's CPU, and whether each Conductor's chat is the same element as before.
 * Asserts (the regression): no chat view is unmounted and no agent stopped by a switch, the Main
 * chats are never remounted, and after the burst a key typed into the box shows within 250 ms.
 * WSW_SHOTS=<dir> saves light and dark pictures of both workspaces after the burst.
 */
const RUNS = Number(process.env.WSW_RUNS || 12)
const BURST = Number(process.env.WSW_BURST || 20)
const OUT = process.env.WSW_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

/** Before React loads: count commits, components run, and components unmounted, by name. */
const HOOK = (): void => {
  const w = window as unknown as Record<string, unknown>
  const st = {
    commits: 0,
    fibers: 0,
    unmounted: {} as Record<string, number>,
    origins: {} as Record<string, number>
  }
  w.__wsw = st
  const nameOf = (t: unknown): string => {
    if (!t) return ''
    if (typeof t === 'function')
      return (
        (t as { displayName?: string; name?: string }).displayName ||
        (t as { name: string }).name ||
        ''
      )
    const o = t as { displayName?: string; render?: { name?: string }; type?: unknown }
    return o.displayName || o.render?.name || nameOf(o.type)
  }
  type F = {
    child: F | null
    sibling: F | null
    alternate: F | null
    flags: number
    tag: number
    type: unknown
  }
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(r: unknown) {
      ;(this as { renderers: Map<number, unknown> }).renderers.set(1, r)
      return 1
    },
    checkDCE: (): void => undefined,
    onScheduleFiberRoot: (): void => undefined,
    onPostCommitFiberRoot: (): void => undefined,
    onCommitFiberUnmount: (_id: number, f: { type: unknown }): void => {
      const n = nameOf(f.type)
      if (n) st.unmounted[n] = (st.unmounted[n] ?? 0) + 1
    },
    onCommitFiberRoot(_id: number, root: { current: unknown }) {
      st.commits++
      const isComp = (f: F): boolean =>
        f.tag === 0 || f.tag === 1 || f.tag === 11 || f.tag === 14 || f.tag === 15
      // Components run, and where each re-render started (one that ran while its parent did not).
      const stack: [F, boolean][] = [[root.current as F, false]]
      while (stack.length) {
        const [f, parentRan] = stack.pop()!
        let ran = parentRan
        if (isComp(f)) {
          ran = (f.flags & 1) === 1
          if (ran) {
            st.fibers++
            if (!parentRan) {
              const n = nameOf(f.type) || '?'
              st.origins[n] = (st.origins[n] ?? 0) + 1
            }
          }
        }
        if (f.sibling) stack.push([f.sibling, parentRan])
        if (f.child && (!f.alternate || f.child !== f.alternate.child)) stack.push([f.child, ran])
      }
    }
  }
}

const ev = <R, A = undefined>(
  app: ElectronApplication,
  fn: (e: typeof import('electron'), a: A) => R | Promise<R>,
  a?: A
): Promise<R> => app.evaluate(fn as never, a as never) as Promise<R>

interface Sample {
  paint: number
  origins?: string
  longTasks: number
  longest: number
  blocked: number
  commits: number
  rendered: number
  unmountedChats: number
  stops: number
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : 0
}

test('switching workspaces stays responsive and keeps every agent running', async () => {
  test.skip(process.env.PERF !== '1', 'set PERF=1')
  test.skip(!process.env.COVE_PERF_DATA, 'set COVE_PERF_DATA (copies of a store in use)')
  test.setTimeout(30 * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-wsw-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(process.env.COVE_PERF_DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, '..', 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_FAKE_WORKING: '1',
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await ev(app, ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1440, 900)
      w.webContents.setBackgroundThrottling(false)
    })
    await page.context().addInitScript(HOOK)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    // Every agent:stop the window sends main (a chat view unmounting stops its agent).
    await ev(app, ({ BrowserWindow }) => {
      const g = globalThis as unknown as { __stops: string[] }
      g.__stops = []
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.webContents.on('ipc-message', (_e, ch, _id, why) => {
        if (ch === 'agent:stop') g.__stops.push(String(why))
      })
    })

    // The two workspaces and the Conductor to open in each.
    const plan = { st: await page.evaluate(() => window.cove.spacesList()) }
    expect(plan.st.spaces.length, 'needs two workspaces').toBeGreaterThanOrEqual(2)
    const spaceA = plan.st.active
    const spaceB = plan.st.spaces.find((s) => s.id !== spaceA)!.id
    const nameOfSpace = (id: string): string => plan.st.spaces.find((s) => s.id === id)!.name
    const switchTo = async (id: string, wait = true): Promise<void> => {
      await page.locator('[data-testid=workspace-switcher]').click()
      await page.getByRole('menuitemradio', { name: nameOfSpace(id) }).click()
      if (wait)
        await expect(page.locator('[data-testid=workspace-switcher]')).toHaveText(
          new RegExp(nameOfSpace(id))
        )
    }
    // The biggest Conductor in the workspace on screen.
    const biggest = async (want?: string): Promise<{ id: string; name: string }> =>
      page.evaluate(async (w) => {
        const over = await window.cove.conductorOverview()
        const tree = await window.cove.storeTree()
        const ws = tree.flatMap((g) => g.workspaces)
        const rows = over.filter((o) => ws.some((x) => x.id === o.workspaceId))
        const top =
          (w ? rows.find((o) => ws.find((x) => x.id === o.workspaceId)!.name === w) : null) ??
          [...rows].sort((a, b) => b.total - a.total)[0]
        return { id: top.workspaceId, name: ws.find((x) => x.id === top.workspaceId)!.name }
      }, want)
    const openConductor = async (p: { id: string; name: string }): Promise<void> => {
      await page
        .getByTestId('sidebar-conductor-row')
        .filter({ hasText: p.name })
        .first()
        .locator('.sidebar-conductor-name')
        .click()
      await expect(
        page.locator(`[data-ws="${p.id}"] [data-conductor-main] textarea.easy-input`)
      ).toBeVisible({
        timeout: 60_000
      })
    }
    const a = await biggest(process.env.WSW_A)
    await openConductor(a)
    await switchTo(spaceB)
    const b = await biggest(process.env.WSW_B)
    await openConductor(b)
    console.log(
      `WSW projects: ${a.name} (${nameOfSpace(spaceA)}) ↔ ${b.name} (${nameOfSpace(spaceB)})`
    )
    await page.waitForTimeout(4000)
    // Mark both Main chats: a remounted (or unmounted) chat has lost the mark.
    const mark = (): Promise<void> =>
      page.evaluate(
        (ids) => {
          for (const id of ids)
            document
              .querySelector(`[data-ws="${id}"] [data-conductor-main]`)
              ?.setAttribute('data-wsw-mark', id)
        },
        [a.id, b.id]
      )
    const marked = (id: string): Promise<boolean> =>
      page.evaluate((i) => !!document.querySelector(`[data-ws="${i}"] [data-wsw-mark="${i}"]`), id)
    await mark()
    let remounts = 0
    const aMounted = await marked(a.id)
    console.log("WSW after first switch away, the other workspace's Main still mounted:", aMounted)
    if (!aMounted) remounts++

    const reset = async (): Promise<void> => {
      await ev(app, () => {
        ;(globalThis as unknown as { __stops: string[] }).__stops = []
      })
      await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>
        const p = w.__wsw as { commits: number; fibers: number; unmounted: Record<string, number> }
        p.commits = 0
        p.fibers = 0
        p.unmounted = {}
        ;(p as unknown as { origins: Record<string, number> }).origins = {}
        const lt: { s: number; d: number }[] = []
        const o = new PerformanceObserver((l) => {
          for (const e of l.getEntries()) lt.push({ s: e.startTime, d: e.duration })
        })
        o.observe({ type: 'longtask', buffered: false })
        const arm = { t0: performance.now(), down: -1, lt, o }
        w.__arm = arm
        // The press on the workspace in the menu: where a switch's time starts.
        window.addEventListener(
          'pointerdown',
          (e) => {
            if ((e.target as Element).closest?.('[role=menuitemradio]')) arm.down = e.timeStamp
          },
          { capture: true }
        )
      })
    }
    const collect = async (): Promise<Omit<Sample, 'paint'>> => {
      const r = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>
        const arm = w.__arm as {
          t0: number
          lt: { s: number; d: number }[]
          o: PerformanceObserver
        }
        arm.o.disconnect()
        const p = w.__wsw as { commits: number; fibers: number; unmounted: Record<string, number> }
        return {
          longTasks: arm.lt.length,
          longest: Math.max(0, ...arm.lt.map((l) => l.d)),
          blocked: arm.lt.reduce((s, l) => s + l.d, 0),
          commits: p.commits,
          rendered: p.fibers,
          unmountedChats: p.unmounted.EasyChat ?? 0,
          origins: Object.entries((p as unknown as { origins: Record<string, number> }).origins)
            .sort((x, y) => y[1] - x[1])
            .slice(0, 12)
            .map(([n, c]) => `${n}:${c}`)
            .join(' ')
        }
      })
      const stops = await ev(
        app,
        () => (globalThis as unknown as { __stops: string[] }).__stops.length
      )
      return { ...r, stops }
    }
    const cpu = async (): Promise<number> =>
      ev(app, ({ app: a }) =>
        a
          .getAppMetrics()
          .filter((m) => m.type === 'Tab')
          .reduce((s, m) => s + m.cpu.percentCPUUsage, 0)
      )

    // What a switch asks main for, timed in the page (WSW_IPC=1).
    if (process.env.WSW_IPC === '1') {
      const t = await page.evaluate(async () => {
        const time = async (f: () => Promise<unknown>): Promise<number> => {
          const t0 = performance.now()
          await f()
          return Math.round(performance.now() - t0)
        }
        const out: Record<string, number[]> = {}
        for (let i = 0; i < 5; i++) {
          for (const [k, f] of Object.entries({
            tree: () => window.cove.storeTree(),
            parked: () => window.cove.storeParked(),
            chatListAll: () => window.cove.chatListAll(),
            spacesList: () => window.cove.spacesList(),
            spacesIcons: () => window.cove.spacesIcons(),
            overview: () => window.cove.conductorOverview()
          }))
            (out[k] ??= []).push(await time(f))
        }
        return out
      })
      console.log('WSW ipc ms', JSON.stringify(t))
    }

    // Measured switches: each one waits until the other workspace's Conductor is on screen.
    const samples: Sample[] = []
    let here = spaceB
    for (let i = 0; i < RUNS; i++) {
      const to = here === spaceA ? spaceB : spaceA
      const target = to === spaceA ? a : b
      await reset()
      const t0 = Date.now()
      await switchTo(to, false)
      // A workspace shows the project it was on last; open it if this build forgot it.
      const box = page.locator(`[data-ws="${target.id}"] [data-conductor-main] textarea.easy-input`)
      if (!(await box.isVisible().catch(() => false))) {
        try {
          await expect(box).toBeVisible({ timeout: 1500 })
        } catch {
          await openConductor(target)
        }
      }
      // In the page: from the press to the first frame drawn with the other workspace's chat on screen.
      const inPage = await page.evaluate(
        (sel) =>
          new Promise<number>((resolve) => {
            const arm = (window as unknown as { __arm: { down: number } }).__arm
            const tick = (): void => {
              const el = document.querySelector(sel) as HTMLElement | null
              if (el && el.getClientRects().length > 0)
                setTimeout(() => resolve(arm.down >= 0 ? performance.now() - arm.down : -1))
              else requestAnimationFrame(tick)
            }
            requestAnimationFrame(tick)
          }),
        `[data-ws="${target.id}"] [data-conductor-main] textarea.easy-input`
      )
      const paint = Math.round(inPage >= 0 ? inPage : Date.now() - t0)
      if (!(await marked(target.id))) remounts++
      await mark()
      await page.waitForTimeout(600)
      samples.push({ paint, ...(await collect()) })
      here = to
    }
    console.log('WSW per switch', JSON.stringify(samples))

    // A burst: as fast as the menu goes.
    await page.waitForTimeout(1500)
    await reset()
    await cpu()
    const burst0 = Date.now()
    for (let i = 0; i < BURST; i++) {
      const to = here === spaceA ? spaceB : spaceA
      // Waits for the switcher's label only (a real switch each time), never for the view.
      await switchTo(to, true)
      here = to
    }
    const burstMs = Date.now() - burst0
    const burstCpu = await cpu()
    await page.waitForTimeout(1200)
    const burst = await collect()
    // Settled on `here`: the box answers a key at once.
    const target = here === spaceA ? a : b
    const box = page.locator(`[data-ws="${target.id}"] [data-conductor-main] textarea.easy-input`)
    await expect(box).toBeVisible({ timeout: 15_000 })
    await box.click()
    const typed0 = Date.now()
    await page.keyboard.type('x')
    await expect(box).toHaveValue(/x$/, { timeout: 5000 })
    const typeMs = Date.now() - typed0
    await page.keyboard.press('Backspace')
    const keptA = await marked(a.id)
    const keptB = await marked(b.id)

    const report = {
      projects: `${a.name} ↔ ${b.name}`,
      switches: samples.length,
      paintMedian: median(samples.map((s) => s.paint)),
      paintWorst: Math.max(...samples.map((s) => s.paint)),
      blockedMedian: median(samples.map((s) => s.blocked)),
      longestTask: Math.max(...samples.map((s) => s.longest)),
      renderedMedian: median(samples.map((s) => s.rendered)),
      unmountedChats: samples.reduce((s, x) => s + x.unmountedChats, 0),
      agentStops: samples.reduce((s, x) => s + x.stops, 0),
      burst: { switches: BURST, ms: burstMs, rendererCpu: Math.round(burstCpu), ...burst },
      typeAfterBurstMs: typeMs,
      mainChatsKept: { [a.name]: keptA, [b.name]: keptB },
      mainRemounts: remounts
    }
    console.log('WSW report', JSON.stringify(report, null, 2))

    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        for (const sp of [spaceA, spaceB]) {
          if (here !== sp) await switchTo(sp)
          here = sp
          await page.waitForTimeout(800)
          await page.screenshot({
            path: join(OUT, `${nameOfSpace(sp)}-${dark ? 'dark' : 'light'}.png`)
          })
        }
      }
    }

    expect(report.unmountedChats, 'chat views unmounted by switching').toBe(0)
    expect(report.agentStops, 'agents stopped by switching').toBe(0)
    expect(remounts, 'Main chats remounted by switching').toBe(0)
    expect(keptA && keptB, 'Main chats remounted by the burst').toBe(true)
    expect(typeMs, 'a key after the burst').toBeLessThan(250)
  } finally {
    await app.close()
  }
})
