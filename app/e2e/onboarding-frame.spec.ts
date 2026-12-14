import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Setting up on a fresh profile: two steps (your agents, the Conductor) in ONE frame that keeps
 * its size and place from the first moment to the last, with Skip and the way on in the same
 * spots on every step; Skip on every step, Skip setup to leave it all, Return / Esc.
 *
 * ONB_SHOTS=<dir> saves every step in light and dark at 1440x900 and 800x500 and writes the
 * frame's measurements to <dir>/frames.json. ONB_REAL=1 leaves the agents' detection alone
 * (what this Mac really has) instead of the stand-in.
 */
const OUT = process.env.ONB_SHOTS
const REAL = process.env.ONB_REAL === '1'

type Rect = { x: number; y: number; w: number; h: number }
const frames: Record<string, Rect & { skip: Rect; primary: Rect; skipAll: Rect }> = {}

let app: ElectronApplication
let page: Page
let data: string
test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'cove-onb-frame-'))
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  if (!REAL)
    // Claude Code connected, Codex missing, Antigravity installed but signed out.
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { agents: 'claude' | 'none' }
      g.agents = 'claude'
      ipcMain.removeHandler('env:detect')
      ipcMain.handle('env:detect', async () => {
        // As slow as a first real probe, so the frame is seen while it checks.
        await new Promise((r) => setTimeout(r, 600))
        const on = g.agents === 'claude'
        return {
          claude: { installed: on, loggedIn: on, version: on ? '2.1.330' : null },
          codex: { installed: false, loggedIn: false, version: null },
          antigravity: { installed: true, loggedIn: false, version: '1.2.0' },
          loggedIn: on,
          claudeInstalled: on,
          claudeVersion: on ? '2.1.330' : null
        }
      })
    })
})

test.afterAll(async () => {
  if (OUT) writeFileSync(join(OUT, 'frames.json'), JSON.stringify(frames, null, 2))
  await app?.close()
  rmSync(data, { recursive: true, force: true })
})

const agents = (who: 'claude' | 'none'): Promise<void> =>
  app.evaluate((_e, w) => {
    ;(globalThis as unknown as { agents: string }).agents = w
  }, who)

async function fresh(size: [number, number]): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
    size
  )
  await page.evaluate(() => {
    // One key at a time: the app mirrors setItem / removeItem to its store (clear() is not).
    for (const k of Object.keys(localStorage)) localStorage.removeItem(k)
    sessionStorage.setItem('cove.introPlayed', '1')
  })
  await page.reload()
  await expect(page.getByTestId('onboarding-frame')).toBeVisible({ timeout: 15000 })
}

const rectOf = (sel: string): Promise<Rect> =>
  page.locator(sel).evaluate((el) => {
    const r = el.getBoundingClientRect()
    return {
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height)
    }
  })

/** The frame and the footer's fixed spots, after the step's entrance settled. */
async function measure(name: string): Promise<(typeof frames)[string]> {
  await page.waitForTimeout(500)
  const m = {
    ...(await rectOf('[data-testid="onboarding-frame"]')),
    skip: await rectOf('[data-testid="onboarding-skip"]'),
    primary: await rectOf('.ob-primary'),
    skipAll: await rectOf('[data-testid="onboarding-skip-all"]')
  }
  frames[name] = m
  return m
}

async function shoot(name: string): Promise<void> {
  if (!OUT) return
  mkdirSync(OUT, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => {
      nativeTheme.themeSource = t
    }, theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.evaluate((t) => {
      document.documentElement.setAttribute('data-theme', t)
      for (const v of Array.from(document.querySelectorAll('video'))) {
        v.pause()
        if (Number.isFinite(v.duration)) v.currentTime = Math.max(0, v.duration - 0.3)
      }
    }, theme)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(OUT, `${name}-${theme}.png`) })
  }
}

const same = (a: Rect, b: Rect): void => {
  expect(b.x).toBe(a.x)
  expect(b.y).toBe(a.y)
  expect(b.w).toBe(a.w)
  expect(b.h).toBe(a.h)
}

for (const size of [
  [1440, 900],
  [800, 500]
] as [number, number][]) {
  test(`${size[0]}x${size[1]}: one frame, the same size and place, on every step`, async () => {
    if (!REAL) await agents('claude')
    await fresh(size)
    const tag = `${size[0]}x${size[1]}`
    // While the agents are being checked, the frame is already there, at its size.
    const checking = await measure(`${tag}-0-checking`)
    await expect(page.locator('.onboarding-agent').first()).toBeVisible({ timeout: 30000 })
    const one = await measure(`${tag}-1-agents`)
    same(checking, one)
    await expect(page.getByTestId('onboarding-step')).toHaveText('Step 1 of 3 · Your agents')
    // Every agent this Mac can run, each with its own state; one connected is enough.
    const rows = page.locator('.onboarding-agent')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Claude Code')
    await expect(rows.nth(1)).toContainText('Codex')
    await expect(rows.nth(2)).toContainText('Antigravity')
    await expect(rows.nth(2)).toContainText('Gemini')
    if (!REAL) {
      await expect(rows.nth(0)).toContainText('Connected')
      await expect(rows.nth(1)).toContainText('Not installed')
      await expect(rows.nth(1).getByRole('button', { name: 'Install' })).toBeVisible()
      await expect(rows.nth(2)).toContainText('Sign-in required')
      await expect(rows.nth(2).getByRole('button', { name: 'Sign in' })).toBeVisible()
      await expect(page.getByTestId('onboarding-agents-intro')).toContainText(
        'Claude Code is connected; one is enough'
      )
    }
    // The picture sits inside the frame's middle, clear of the header and the footer.
    const pic = await rectOf('[data-testid="onboarding-example"]')
    const head = await rectOf('.ob-head')
    const foot = await rectOf('.ob-foot')
    expect(pic.y).toBeGreaterThanOrEqual(head.y + head.h)
    expect(pic.y + pic.h).toBeLessThanOrEqual(foot.y)
    // All three fit in the frame without scrolling, even in the smallest window.
    const lastRow = await rectOf('.onboarding-agent:nth-child(3)')
    const body = await rectOf('.ob-body')
    expect(lastRow.y + lastRow.h).toBeLessThanOrEqual(body.y + body.h)
    await shoot(`${tag}-1-agents`)

    // Across the step change, every animation frame: the frame's box, the picture's element
    // (marked, so a new one would show), and how much of the words is on screen (the old
    // step's opacity plus the new one's: never a blank moment).
    await page.evaluate(() => {
      const w = window as unknown as { obSamples: unknown[]; obStop: boolean }
      const ex = document.querySelector('[data-testid="onboarding-example"]') as HTMLElement & {
        obMark?: number
      }
      ex.obMark = 1
      w.obSamples = []
      w.obStop = false
      const t0 = performance.now()
      const tick = (): void => {
        const f = document
          .querySelector('[data-testid="onboarding-frame"]')!
          .getBoundingClientRect()
        const e = document.querySelector('[data-testid="onboarding-example"]') as
          (HTMLElement & { obMark?: number }) | null
        const bodies = Array.from(document.querySelectorAll('.ob-body')) as HTMLElement[]
        // The most visible of the two steps' words in this frame.
        const words = Math.max(0, ...bodies.map((b) => Number(getComputedStyle(b).opacity)))
        w.obSamples.push({
          t: Math.round(performance.now() - t0),
          frame: [f.x, f.y, f.width, f.height].map(Math.round).join(','),
          sameExample: !!e && e.obMark === 1,
          focus: e?.dataset.focus,
          bodies: bodies
            .map((b) => `${b.dataset.body}:${Number(getComputedStyle(b).opacity).toFixed(2)}`)
            .join(' '),
          words: Number(words.toFixed(3))
        })
        if (!w.obStop) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    // Pictures every 50 ms through the change, for the eye.
    const pics: Promise<void>[] = []
    const shotDir = OUT ? join(OUT, `${tag}-transition`) : null
    if (shotDir) mkdirSync(shotDir, { recursive: true })
    const filming = (async () => {
      for (let i = 0; i < 12 && shotDir; i++) {
        const at = Date.now()
        pics.push(
          page
            .screenshot({ path: join(shotDir, `f${String(i).padStart(2, '0')}.png`) })
            .then(() => {})
        )
        await new Promise((r) => setTimeout(r, Math.max(0, 50 - (Date.now() - at))))
      }
    })()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await filming
    await Promise.all(pics)
    await page.waitForTimeout(700)
    const samples = (await page.evaluate(() => {
      const w = window as unknown as { obSamples: unknown[]; obStop: boolean }
      w.obStop = true
      return w.obSamples
    })) as {
      t: number
      frame: string
      sameExample: boolean
      focus: string
      words: number
      bodies: string
    }[]
    if (OUT) writeFileSync(join(OUT, `${tag}-transition.json`), JSON.stringify(samples, null, 1))
    expect(samples.length).toBeGreaterThan(10)
    expect(new Set(samples.map((x) => x.frame)).size).toBe(1)
    expect(samples.every((x) => x.sameExample)).toBe(true)
    expect(samples.at(-1)!.focus).toBe('conductor')
    // The two steps' words never sit on top of each other (text over text is a smudge): in no
    // frame are both more than a quarter there. The old leave in 130 ms, the new follow.
    const both = samples.map((x) =>
      Math.min(
        ...x.bodies.split(' ').map((b) => (x.bodies.includes(' ') ? Number(b.split(':')[1]) : 0))
      )
    )
    expect(Math.max(...both)).toBeLessThan(0.25)
    await expect(page.getByTestId('onboarding-conductor')).toBeVisible()
    await expect(page.getByTestId('onboarding-step')).toHaveText('Step 2 of 3 · The Conductor')
    const two = await measure(`${tag}-2-conductor`)
    same(one, two)
    // Skip and the way on stay where they were: Skip at the left, the main button at the right edge.
    same(one.skipAll, two.skipAll)
    expect(two.skip.x).toBe(one.skip.x)
    expect(two.skip.y).toBe(one.skip.y)
    expect(two.primary.x + two.primary.w).toBe(one.primary.x + one.primary.w)
    expect(two.primary.y).toBe(one.primary.y)
    // Nothing spills out of the frame: the body scrolls inside it when the window is small.
    const fits = await page.evaluate(() => {
      const f = document.querySelector('[data-testid="onboarding-frame"]')!.getBoundingClientRect()
      return f.right <= innerWidth && f.bottom <= innerHeight && f.left >= 0 && f.top >= 0
    })
    expect(fits).toBe(true)
    await shoot(`${tag}-2-conductor`)

    await page.getByTestId('onboarding-skip').click()
    await expect(page.getByTestId('onboarding-step')).toHaveText('Step 3 of 3 · Your phone')
    await page.getByTestId('onboarding-skip').click()
    await expect(page.locator('.sidebar')).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('cove.onboarded'))).toBe('1')
    await shoot(`${tag}-3-app`)
  })
}

test('skip at the first step: no agent needed, the Conductor next, then the app', async () => {
  test.skip(REAL, 'needs the stand-in')
  await agents('none')
  await fresh([1440, 900])
  await expect(page.locator('.onboarding-agent').first()).toBeVisible({ timeout: 30000 })
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled()
  await shoot('skip-1-no-agent')
  await page.getByTestId('onboarding-skip').click()
  await expect(page.getByTestId('onboarding-conductor')).toBeVisible()
  // With no project yet, the Conductor's way on chooses one.
  await expect(page.getByTestId('onboarding-conductor-pick')).toHaveText(/Choose a project folder/)
  await page.getByTestId('onboarding-skip').click()
  await expect(page.getByTestId('onboarding-phone')).toBeVisible()
  await page.getByTestId('onboarding-skip').click()
  await expect(page.locator('.sidebar')).toBeVisible()
  // Nothing skipped is a dead end: the Conductor and Apple Mail are offered in place.
  await expect(page.getByTestId('start-conductor-card')).toBeVisible()
  await expect(page.locator('.connections-offer')).toBeVisible()
  await shoot('skip-2-app')
})

test('Skip setup leaves from any step; Return goes on, Esc skips, a held Return does not run through', async () => {
  test.skip(REAL, 'needs the stand-in')
  await agents('claude')
  await fresh([1440, 900])
  await expect(page.locator('.onboarding-agent').first()).toContainText('Connected', {
    timeout: 30000
  })
  // Skip setup on the first step: straight into the app.
  await page.getByTestId('onboarding-skip-all').click()
  await expect(page.locator('.sidebar')).toBeVisible()

  await fresh([1440, 900])
  await expect(page.locator('.onboarding-agent').first()).toContainText('Connected', {
    timeout: 30000
  })
  // Return on the page: on to the Conductor. A held Return repeats; repeats are ignored.
  await page.waitForTimeout(400)
  await page.locator('.ob-body.entering h1').click()
  await page.keyboard.down('Enter')
  await expect(page.getByTestId('onboarding-conductor')).toBeVisible()
  await page.keyboard.up('Enter')
  await page.waitForTimeout(400)
  await expect(page.getByTestId('onboarding-conductor')).toBeVisible()
  // Skip setup from the middle step too.
  await page.getByTestId('onboarding-skip-all').click()
  await expect(page.locator('.sidebar')).toBeVisible()

  await fresh([1440, 900])
  await expect(page.locator('.onboarding-agent').first()).toContainText('Connected', {
    timeout: 30000
  })
  // Esc skips the step it is on, three times to the app.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('onboarding-conductor')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('onboarding-phone')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.sidebar')).toBeVisible()
})
