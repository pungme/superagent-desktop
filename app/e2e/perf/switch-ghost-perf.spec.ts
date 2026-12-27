import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'fs'
import { tmpdir, loadavg, cpus } from 'os'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * Conductor → Conductor with the browser open: how long the page of the Conductor you left stays in
 * the window after the next Conductor is painted (the ghost), how long its place is empty before that
 * (the hole), and how long the click takes. On a clone of a real store.
 *
 *   PERF=1 COVE_PERF_DATA=<data_copy folder> npx playwright test e2e/perf/switch-ghost-perf.spec.ts
 *
 * The page is a native view above all HTML, so the DOM cannot say when it leaves: main's
 * addChildView / removeChildView are timed. Two Conductors have a page (A, B), a third has none (C).
 * GHOST_RUNS (10) round trips A → B → C → A; GHOST_LOAD=<n> keeps n busy processes beside it
 * for a second pass (45 is about the load of the report); GHOST_REPORT=<file>; PERF_APP_MAIN another
 * build. GHOST_SHOTS=<folder> instead saves frames of a page → none and a page → page switch in light
 * and dark, with each read of a Conductor held 400 ms in main (as slow as the worst one measured): the
 * window's own screencast frames and the pages that were in the window at each moment, stacked into
 * strips by scripts/_ghost-strips.py.
 * The window is really on screen so it paints, fully transparent and click-through.
 */
const DATA = process.env.COVE_PERF_DATA
const RUNS = Number(process.env.GHOST_RUNS || 10)
const LOAD = Number(process.env.GHOST_LOAD || 0)
const SHOTS = process.env.GHOST_SHOTS
const MAIN = process.env.PERF_APP_MAIN || join(__dirname, '..', '..', 'out', 'main', 'index.js')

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

interface Proj {
  ws: string
  chat: string
  name: string
}
interface Ev {
  t: number
  op: 'add' | 'remove'
  url: string
}
interface Shown {
  t0: number
  /** The DOM showed it (React's commit), its frame began, its frame was drawn. */
  commit: number
  frame: number
  paint: number
}
interface Switch {
  commit: number
  frame: number
  kind: string
  paint: number
  gone: number
  ghost: number
  next: number
  mainLag: number
}

async function ev<A, R>(
  app: ElectronApplication,
  fn: (e: typeof import('electron'), arg: A) => R | Promise<R>,
  arg?: A
): Promise<R> {
  for (let i = 0; ; i++) {
    try {
      return (await app.evaluate(fn as never, arg as never)) as R
    } catch (e) {
      if (i >= 15 || !String(e).includes('garbage collected')) throw e
      await new Promise((r) => setTimeout(r, 50))
    }
  }
}

/** Time every native view put into and taken out of the window, and how late main's timer runs. */
const watchViews = (app: ElectronApplication): Promise<void> =>
  ev(app, ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
    const g = globalThis as unknown as Record<string, unknown>
    const log: unknown[] = []
    g.__views = log
    const now = (): number => performance.timeOrigin + performance.now()
    const cv = w.contentView
    const inTree = new Set<unknown>()
    const url = (v: unknown): string =>
      (v as { webContents?: Electron.WebContents }).webContents?.getURL() ?? ''
    const boxes: Record<string, Electron.Rectangle> = {}
    g.__boxes = boxes
    const add = cv.addChildView.bind(cv)
    const rem = cv.removeChildView.bind(cv)
    cv.addChildView = (v, i) => {
      add(v, i)
      if (!inTree.has(v)) log.push({ t: now(), op: 'add', url: url(v) })
      inTree.add(v)
    }
    cv.removeChildView = (v) => {
      if (inTree.has(v)) boxes[url(v)] = v.getBounds()
      rem(v)
      if (inTree.delete(v)) log.push({ t: now(), op: 'remove', url: url(v) })
    }
    const lags: { t: number; ms: number }[] = []
    g.__lags = lags
    let last = now()
    setInterval(() => {
      const n = now()
      if (n - last > 15) lags.push({ t: n, ms: n - last - 5 })
      last = n
    }, 5)
  })

/** Every read of a Conductor holds main for `ms`, as on a busy Mac. */
const slowReads = (app: ElectronApplication, ms: number): Promise<void> =>
  ev(
    app,
    ({ ipcMain }, hold) => {
      const m = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> }
      )._invokeHandlers
      const real = m.get('conductor:get')!
      m.set('conductor:get', (...a) => {
        const until = Date.now() + hold
        while (Date.now() < until);
        return real(...a)
      })
    },
    ms
  )

/** What happened since `t`; reads only, so a retried evaluate loses nothing. */
const since = (app: ElectronApplication, t: number): Promise<{ log: Ev[]; lag: number }> =>
  ev(
    app,
    (_e, from) => {
      const g = globalThis as unknown as { __views: Ev[]; __lags: { t: number; ms: number }[] }
      return {
        log: g.__views.filter((x) => x.t >= from),
        lag: Math.max(0, ...g.__lags.filter((x) => x.t >= from).map((x) => x.ms))
      }
    },
    t
  )

/** Click a Conductor in the sidebar; when the click was, and when its view was painted. */
async function click(page: Page, to: Proj): Promise<Shown> {
  await page.evaluate((ws) => {
    const w = window as unknown as { __sw: Promise<Shown> }
    w.__sw = new Promise((resolve) => {
      let t0 = 0
      window.addEventListener(
        'pointerdown',
        (e) => {
          t0 = performance.timeOrigin + e.timeStamp
          const host = document.querySelector<HTMLElement>(`.workspace-host[data-ws="${ws}"]`)
          const now = (): number => performance.timeOrigin + performance.now()
          let commit = 0
          const mo = new MutationObserver(() => {
            if (!commit && host && host.style.display !== 'none') commit = now()
          })
          if (host) mo.observe(host, { attributes: true, attributeFilter: ['style'] })
          const tick = (): void => {
            const h =
              host ?? document.querySelector<HTMLElement>(`.workspace-host[data-ws="${ws}"]`)
            if (h && h.style.display !== 'none' && h.querySelector('.chat-mount')) {
              const frame = now()
              mo.disconnect()
              // Posted from this frame's rAF: runs once the frame is drawn.
              const c = new MessageChannel()
              c.port1.onmessage = () =>
                resolve({ t0, commit: commit || frame, frame, paint: now() })
              c.port2.postMessage(0)
            } else requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        },
        { capture: true, once: true }
      )
    })
  }, to.ws)
  await page
    .locator(`[data-testid=sidebar-conductor-row][data-ws="${to.ws}"] .sidebar-conductor-name`)
    .click({ force: true, timeout: 60_000 })
  return page.evaluate(() => (window as unknown as { __sw: Promise<Shown> }).__sw)
}

test('switching Conductors: the old page leaves with the view', async () => {
  test.skip(process.env.PERF !== '1' || !DATA, 'set PERF=1 and COVE_PERF_DATA')
  test.setTimeout(30 * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-ghost-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('chmod', ['-R', 'u+w', data])
  // A project's own saved address would win over the test's page (and open a real site).
  execFileSync('sqlite3', [join(data, 'cove.db'), 'update workspaces set browserUrl = null'])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  // Each project's page in its own colour, so a picture says whose page it is.
  const server: Server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').slice(1))
    const bg = name.startsWith('A') ? '#e4572e' : '#2e86ab'
    res.setHeader('content-type', 'text/html')
    res.end(
      `<title>${name}</title><body style="margin:0;background:${bg};color:#fff;font:600 44px system-ui;padding:40px">Page of ${name}${'<p style="font-size:18px;font-weight:400">A line of the page.</p>'.repeat(60)}</body>`
    )
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const burners: ChildProcess[] = []
  const app = await electron.launch({
    args: [MAIN, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_FAKE_WORKING: '1',
      COVE_E2E_TRUE_SIGHT: '1',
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
      localStorage.setItem('cove.sidebarCollapsed', '0') // the copy may have it folded
      localStorage.setItem('cove.e2e', '1')
    })
    const winId = await ev(app, ({ BrowserWindow, BaseWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1440, 900)
      w.webContents.setBackgroundThrottling(false)
      return (BaseWindow.prototype.isVisible.call(w), w.id)
    })
    await watchViews(app)
    await ev(
      app,
      ({ BrowserWindow, BaseWindow }, id) => {
        const w = BrowserWindow.fromId(id)!
        w.setOpacity(0)
        w.setIgnoreMouseEvents(true)
        w.setAlwaysOnTop(true, 'floating')
        BaseWindow.prototype.showInactive.call(w)
      },
      winId
    )
    // The Conductors with the most agents: two get a page, the third stays without one.
    const top: Proj[] = await page.evaluate(async () => {
      const over = await window.cove.conductorOverview()
      const out: { ws: string; chat: string; name: string }[] = []
      for (const o of [...over].sort((a, b) => b.total - a.total)) {
        const st = await window.cove.conductorGet(o.workspaceId)
        if (st) out.push({ ws: o.workspaceId, chat: st.chatId, name: o.name })
        if (out.length === 3) break
      }
      return out
    })
    expect(top.length, 'three Conductors in the copy').toBe(3)
    const [A, B, C] = top
    await page.evaluate(
      ({ list, base }) => {
        localStorage.removeItem('cove.overlay')
        list.forEach((p, i) => {
          const pane = `${p.ws}::${p.chat}`
          for (const k of ['openFile', 'simOpen', 'boardOpen', 'termOpen', 'filesOpen'])
            localStorage.removeItem(`${k}:${p.chat}`)
          localStorage.setItem(`paneOpen:${p.chat}`, i < 2 ? '1' : '0')
          localStorage.setItem(`browserFor:${pane}`, 'builtin')
          localStorage.removeItem(`browserTabs:${pane}`)
          localStorage.setItem(`viewport:${pane}`, 'none')
          if (i < 2) localStorage.setItem(`paneUrl:${pane}`, `${base}/${'AB'[i]}-${p.name}`)
          else localStorage.removeItem(`paneUrl:${pane}`)
        })
      },
      { list: top, base }
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const focusNow = (): Promise<void> =>
      ev(
        app,
        ({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.webContents.send('app:focus', true),
        winId
      )
    await focusNow()
    const letter = (p: Proj): string => 'ABC'[top.indexOf(p)]
    const mine = (e: Ev, p: Proj): boolean => e.url.startsWith(`${base}/${letter(p)}`)
    // Every one visited, its page loaded, start-up reads done.
    for (const p of [C, A, B, C]) {
      await click(page, p)
      await page.waitForTimeout(1500)
      await focusNow()
      // The project on screen at launch has its pane already, on the page it had: ours instead.
      if (p !== C)
        await page.evaluate(
          ([pane, url]) => window.cove.browserNavigate(pane, url),
          [`${p.ws}::${p.chat}`, `${base}/${letter(p)}-${encodeURIComponent(p.name)}`]
        )
      await page.waitForTimeout(700)
    }
    const { log: seen } = await since(app, 0)
    for (const p of [A, B])
      expect(
        seen.some((e) => e.op === 'add' && (mine(e, p) || e.url === '')),
        `${p.name}'s page was shown`
      ).toBe(true)
    if (process.env.GHOST_DEBUG)
      console.log('GHOST seen', JSON.stringify(seen), JSON.stringify(top))
    // GHOST_PROFILE=<file>: main's CPU over the measured switches.
    const prof = process.env.GHOST_PROFILE
    if (prof)
      await ev(app, async () => {
        const g = globalThis as unknown as Record<string, unknown>
        const { Session } = (
          process as unknown as { getBuiltinModule: (m: string) => typeof import('inspector') }
        ).getBuiltinModule('inspector')
        const s = new Session()
        s.connect()
        g.__prof = s
        await new Promise((r) => s.post('Profiler.enable', r as never))
        await new Promise((r) => s.post('Profiler.start', r as never))
      })

    const all: Switch[] = []
    const go = async (from: Proj, to: Proj, wait = 1200): Promise<void> => {
      const { t0, commit, frame, paint } = await click(page, to)
      await page.waitForTimeout(wait)
      const { log, lag } = await since(app, t0)
      const left = log.filter((e) => e.op === 'remove' && mine(e, from)).pop()
      const came = log.find((e) => e.op === 'add' && mine(e, to))
      all.push({
        kind: `${from === C ? 'none' : 'page'} → ${to === C ? 'none' : 'page'}`,
        commit: commit - t0,
        frame: frame - t0,
        paint: paint - t0,
        gone: left ? left.t - t0 : NaN,
        ghost: left ? left.t - paint : NaN,
        next: came ? came.t - paint : NaN,
        mainLag: lag
      })
    }
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await slowReads(app, 400)
      const cdp = await page.context().newCDPSession(page)
      const frames: { t: number; data: string }[] = []
      cdp.on('Page.screencastFrame', (f) => {
        frames.push({ t: (f.metadata.timestamp ?? 0) * 1000, data: f.data })
        void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined)
      })
      await click(page, A)
      await page.waitForTimeout(1500)
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => {
          document.documentElement.setAttribute('data-theme', t)
          // The sidebar is see-through to the Mac's vibrancy, which a page picture cannot see.
          const st = document.getElementById('ghost-bg') ?? document.createElement('style')
          st.id = 'ghost-bg'
          st.textContent = `html, body { background: ${t === 'dark' ? '#262628' : '#e9e7ea'} !important; }`
          document.head.appendChild(st)
        }, theme)
        for (const [from, to] of [
          [A, C],
          [A, B]
        ] as const) {
          await click(page, to)
          await page.waitForTimeout(1500)
          await click(page, from)
          await page.waitForTimeout(1500)
          frames.length = 0
          await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 })
          await page.waitForTimeout(400)
          const { t0, frame, paint } = await click(page, to)
          await page.waitForTimeout(1500)
          await cdp.send('Page.stopScreencast')
          const { log } = await since(app, 0)
          const boxes = await ev(app, () => (globalThis as unknown as { __boxes: object }).__boxes)
          const name = `${theme}-page-to-${to === C ? 'none' : 'page'}`
          writeFileSync(
            join(SHOTS, `${name}.json`),
            JSON.stringify({ t0, frame, paint, frames, log, boxes })
          )
        }
      }
      return
    }
    await go(C, A)
    all.length = 0
    const pass = async (loaded: boolean): Promise<void> => {
      const from = all.length
      for (let i = 0; i < RUNS; i++) {
        await go(A, B)
        await go(B, C)
        await go(C, A)
      }
      const at = Math.round(loadavg()[0])
      for (const s of all.slice(from))
        s.kind = `${loaded ? 'loaded' : 'calm'} ${s.kind} (load ${at})`
    }
    await pass(false)
    if (LOAD) {
      for (let i = 0; i < LOAD; i++)
        burners.push(spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }))
      await page.waitForTimeout(3000)
      await pass(true)
    }
    if (prof)
      writeFileSync(
        prof,
        JSON.stringify(
          await ev(app, () => {
            const s = (globalThis as unknown as { __prof: import('inspector').Session }).__prof
            return new Promise((res, rej) =>
              s.post('Profiler.stop', (e, r) => (e ? rej(e) : res(r.profile)))
            )
          })
        )
      )
    // Rapid: clicks 120 ms apart, then only the last one's page may be in the window.
    for (const p of [B, C, A, B, A, C, B, A, C]) {
      await click(page, p)
      await page.waitForTimeout(120)
    }
    await page.waitForTimeout(1500)
    const left = await ev(
      app,
      ({ BrowserWindow }, id) =>
        BrowserWindow.fromId(id)!
          .contentView.children.filter((v) => v.getBounds().x < 1430)
          .map((v) => (v as Electron.WebContentsView).webContents?.getURL() ?? '')
          .filter((u) => u.startsWith('http')),
      winId
    )
    expect(left, 'pages in the window after rapid switching to a Conductor without one').toEqual([])

    const stat = (xs: number[]): { med: number; worst: number } | null => {
      const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
      return s.length
        ? { med: Math.round(s[s.length >> 1]), worst: Math.round(s[s.length - 1]) }
        : null
    }
    const table = [...new Set(all.map((s) => s.kind))].map((kind) => {
      const xs = all.filter((s) => s.kind === kind)
      return {
        kind,
        n: xs.length,
        commit: stat(xs.map((x) => x.commit)),
        frame: stat(xs.map((x) => x.frame)),
        clickToPaint: stat(xs.map((x) => x.paint)),
        oldPageGone: stat(xs.map((x) => x.gone)),
        ghost: stat(xs.map((x) => x.ghost)),
        holeWorst: Math.round(Math.max(0, ...xs.map((x) => -x.ghost).filter(Number.isFinite))),
        newPageAfterPaint: stat(xs.map((x) => x.next)),
        mainLag: stat(xs.map((x) => x.mainLag))
      }
    })
    const report = { build: MAIN, load: loadavg()[0], cores: cpus().length, burners: LOAD, table }
    console.log(['GHOST', ...table.map((r) => JSON.stringify(r))].join('\n'))
    if (process.env.GHOST_REPORT)
      writeFileSync(process.env.GHOST_REPORT, JSON.stringify({ ...report, all }, null, 1))
  } finally {
    burners.forEach((b) => b.kill('SIGKILL'))
    await app.close()
    server.close()
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
})
