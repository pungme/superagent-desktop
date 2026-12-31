import {
  test,
  expect,
  _electron as electron,
  type Page,
  type ElectronApplication
} from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Opening a Conductor lands on its newest message on the very first painted frame: no scroll
 * from the top, no jump after rows measure or pictures load, no flash of older messages. Same
 * when switching between projects' Conductors, coming back from an opened agent, and coming back
 * from a plain chat.
 *
 * Runs on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies of cove.db
 * and transcripts.sqlite; cloned again per run with `cp -c`, so the folder itself is never
 * written). Every frame after each click is sampled (rAF, then read after the paint) for the
 * Main chat's distance from the bottom. BOTTOM_SHOTS=<folder> keeps a screencast frame sequence
 * per step and light/dark stills. BOTTOM_A / BOTTOM_B: the two projects' names (default
 * superagent / wepush). BOTTOM_REPORT=1 only reports (for an old build), never fails.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.BOTTOM_SHOTS
const A = process.env.BOTTOM_A ?? 'superagent'
const B = process.env.BOTTOM_B ?? 'wepush'
const REPORT_ONLY = process.env.BOTTOM_REPORT === '1'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

type Sample = {
  t: number
  chat: string | null
  /** Pixels between the view's bottom and the transcript's end; null = no transcript yet. */
  gap: number | null
  rows: number
  count: number
  lastIndex: number
  /** Rows drawn inside the view: 0 with rows to show is an empty frame. */
  inView: number
}

/** Starts sampling every frame (after its paint) into window.__bottom. */
async function startSampling(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __bottom: Sample[]; __bottomOn: boolean }
    w.__bottom = []
    w.__bottomOn = true
    const t0 = performance.now()
    const read = (): void => {
      const root = [
        ...document.querySelectorAll<HTMLElement>('.easy-chat[data-conductor-main]')
      ].find((r) => r.offsetParent !== null && r.getBoundingClientRect().width > 0)
      const s = root?.querySelector<HTMLElement>('.easy-scroll')
      const virt = root?.querySelector<HTMLElement>('.easy-virt')
      const idx = virt
        ? [...virt.querySelectorAll<HTMLElement>(':scope > [data-index]')].map((e) =>
            Number(e.dataset.index)
          )
        : []
      const box = s?.getBoundingClientRect()
      const inView =
        box && virt
          ? [...virt.querySelectorAll<HTMLElement>(':scope > [data-index]')].filter((e) => {
              const r = e.getBoundingClientRect()
              return r.bottom > box.top && r.top < box.bottom && r.height > 0
            }).length
          : 0
      w.__bottom.push({
        inView,
        t: Math.round(performance.now() - t0),
        chat: root?.dataset.chatView ?? null,
        gap: s && virt ? Math.round(s.scrollHeight - s.clientHeight - s.scrollTop) : null,
        rows: idx.length,
        count: Number(virt?.dataset.count ?? 0),
        lastIndex: idx.length ? Math.max(...idx) : -1
      })
    }
    const frame = (): void => {
      if (!w.__bottomOn) return
      // setTimeout from rAF runs after this frame's paint: what was on screen.
      setTimeout(read, 0)
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
}

async function stopSampling(page: Page): Promise<Sample[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __bottom: Sample[]; __bottomOn: boolean }
    w.__bottomOn = false
    return w.__bottom
  })
}

/** Keeps the screencast's frames of one step as numbered JPEGs. */
async function recordFrames(page: Page, dir: string | null): Promise<() => Promise<number>> {
  if (!dir) return async () => 0
  mkdirSync(dir, { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  let n = 0
  cdp.on('Page.screencastFrame', (f) => {
    if (n < 40)
      writeFileSync(
        join(dir, `f${String(n++).padStart(2, '0')}.jpg`),
        Buffer.from(f.data, 'base64')
      )
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined)
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, everyNthFrame: 1 })
  return async () => {
    await cdp.send('Page.stopScreencast').catch(() => undefined)
    await cdp.detach().catch(() => undefined)
    return n
  }
}

test('real data: a Conductor opens at its newest message on the first frame', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-bottom-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-bottom-data-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-bottom-home-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  let app: ElectronApplication | null = null
  const failures: string[] = []
  try {
    app = await electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js'), '--use-mock-keychain', '--password-store=basic'],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        HOME: home,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        NODE_ENV: 'production'
      }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })

    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )

    /** One step: sample every frame from the click until things settle, then judge. */
    const step = async (name: string, act: () => Promise<void>, settle = 2500): Promise<void> => {
      const stop = await recordFrames(page, OUT ? join(OUT, name) : null)
      await startSampling(page)
      await act()
      await page.waitForTimeout(settle)
      const samples = await stopSampling(page)
      const frames = await stop()
      const shown = samples.filter((s) => s.gap !== null && s.rows > 0)
      const off = shown.filter(
        (s) => (s.gap ?? 0) > 2 || s.lastIndex !== s.count - 1 || s.inView === 0
      )
      const first = shown[0]
      console.log(
        `BOTTOM ${name}: ${samples.length} frames sampled, ${shown.length} with the transcript, ` +
          `first at ${first?.t ?? '-'}ms gap=${first?.gap ?? '-'}; ${off.length} off the bottom` +
          (off.length ? ` e.g. ${JSON.stringify(off.slice(0, 6))}` : '') +
          `; screencast frames ${frames}`
      )
      if (OUT) writeFileSync(join(OUT, `${name}.samples.json`), JSON.stringify(samples, null, 1))
      if (!shown.length) failures.push(`${name}: the Conductor's transcript never showed`)
      else if (off.length)
        failures.push(
          `${name}: ${off.length} of ${shown.length} frames were not at the newest message (first ${JSON.stringify(off[0])})`
        )
    }

    const conductorRow = (name: string): ReturnType<Page['locator']> =>
      rows.filter({ hasText: name }).first().locator('.sidebar-conductor-name')
    const panel = page.locator('[data-testid=conductor-panel]:visible')

    // 1. Cold open of the long Conductor (thousands of items, pictures, receipts).
    await step(
      `1-open-${A}`,
      async () => {
        await conductorRow(A).click()
        await expect(panel).toHaveCount(1, { timeout: 30_000 })
      },
      4000
    )
    if (OUT) await page.screenshot({ path: join(OUT, `still-${A}-light.png`) })

    // 2. Another project's Conductor.
    await step(
      `2-switch-${B}`,
      async () => {
        await conductorRow(B).click()
        await expect(panel).toHaveCount(1, { timeout: 30_000 })
      },
      4000
    )

    // 3. Back to the first (already mounted or remounted: either way at the bottom).
    await step(`3-back-${A}`, async () => {
      await conductorRow(A).click()
      await expect(panel).toHaveCount(1, { timeout: 30_000 })
    })

    // 4. Open an agent, then come back.
    const card = panel.locator('.cr .cr-open').first()
    if (await card.count()) {
      await step('4-open-agent', async () => {
        await card.dispatchEvent('click')
        await expect(page.getByTestId('conductor-inspector')).toBeVisible({ timeout: 10_000 })
      })
      await step('5-back-from-agent', async () => {
        await page.getByTestId('conductor-inspector-back').click()
        await expect(panel).toHaveCount(1, { timeout: 10_000 })
      })
      // 6. Open an agent as a full chat (the Conductor leaves the screen), then come back.
      await panel.locator('.cr .cr-open').first().dispatchEvent('click')
      await expect(page.getByTestId('conductor-inspector')).toBeVisible({ timeout: 10_000 })
      await page.getByTestId('conductor-inspector-full').click()
      await page.getByTestId('dock-big-full').click()
      await expect(page.locator('.easy-chat[data-conductor-main]:visible')).toHaveCount(0, {
        timeout: 10_000
      })
      await page.waitForTimeout(800)
      await step('6-back-from-full-chat', async () => {
        await conductorRow(A).click()
        await expect(panel).toHaveCount(1, { timeout: 30_000 })
      })
    }

    // 7. Dark: switch to the other project and back once more, in dark.
    await theme(true)
    await step(`7-dark-${B}`, async () => {
      await conductorRow(B).click()
      await expect(panel).toHaveCount(1, { timeout: 30_000 })
    })
    if (OUT) await page.screenshot({ path: join(OUT, `still-${B}-dark.png`) })
    await step(`8-dark-${A}`, async () => {
      await conductorRow(A).click()
      await expect(panel).toHaveCount(1, { timeout: 30_000 })
    })
    if (OUT) await page.screenshot({ path: join(OUT, `still-${A}-dark.png`) })
    await theme(false)

    // 9. Scrolled up by the person: the wheel is not fought, and coming back keeps the place
    // (normal chats keep it too: the same chat view).
    const scroller = page.locator('.easy-chat[data-conductor-main]:visible .easy-scroll')
    const box = (await scroller.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, -400)
      await page.waitForTimeout(60)
    }
    await page.waitForTimeout(600)
    const gapOf = (): Promise<number> =>
      scroller.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
    const upGap = await gapOf()
    console.log(`BOTTOM 9-scrolled-up: gap ${upGap}`)
    if (upGap < 1000) failures.push(`9: the wheel up was pulled back (gap ${upGap})`)
    await conductorRow(B).click()
    await page.waitForTimeout(1200)
    await conductorRow(A).click()
    await page.waitForTimeout(1500)
    const backGap = await gapOf()
    console.log(`BOTTOM 10-back-after-scrolling-up: gap ${backGap} (left at ${upGap})`)
    // Still mounted: the place it was left at; remounted (another project's chats are let go):
    // the bottom, as any chat opens. Never somewhere else.
    if (backGap !== 0 && Math.abs(backGap - upGap) > 40)
      failures.push(`10: neither the kept place nor the bottom (${upGap} → ${backGap})`)
    if (OUT) await page.screenshot({ path: join(OUT, `still-${A}-kept-place.png`) })

    console.log(
      failures.length ? `BOTTOM FAILURES\n${failures.join('\n')}` : 'BOTTOM all steps at the bottom'
    )
    if (!REPORT_ONLY) expect(failures).toEqual([])
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(data, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(fake, { recursive: true, force: true })
  }
})
