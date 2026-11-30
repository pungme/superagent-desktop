import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * The agent cards' motion (lib/card-motion.ts) on a real-sized store. COVE_PERF_DATA = a folder
 * with copies of cove.db and transcripts.sqlite; the app runs on a copy-on-write clone of it
 * (`cp -c`), so the folder itself is never written. MOTION_SHOTS=<folder> saves frame strips
 * (appear, order change, leave; light and dark). The animations are paused as they start and
 * seeked, so the frames are exact. Opt-in.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.MOTION_SHOTS
const PROJECT = process.env.MOTION_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and MOTION_SHOTS')

/**
 * Every card animation is paused the moment it is made (Element.animate wrapped in the page), so
 * catching one does not depend on how fast a loaded Mac polls.
 */
async function holdMotion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __cmHeld?: boolean }
    if (w.__cmHeld) return
    w.__cmHeld = true
    const orig = Element.prototype.animate
    Element.prototype.animate = function (...args: Parameters<Element['animate']>) {
      const a = orig.apply(this, args)
      queueMicrotask(() => {
        if (a.id === 'card-motion') a.pause()
      })
      return a
    }
  })
}

/** Wait for the cards' animations to exist (already paused); their longest duration. */
async function catchMotion(page: Page): Promise<number> {
  const h = await page.waitForFunction(
    () => {
      const a = document.getAnimations().filter((x) => x.id === 'card-motion')
      if (!a.length) return false
      for (const x of a) x.pause()
      return Math.max(...a.map((x) => Number(x.effect?.getComputedTiming().duration) || 0))
    },
    undefined,
    { polling: 100, timeout: 20_000 }
  )
  return (await h.jsonValue()) as number
}

async function strip(page: Page, panel: Locator, dur: number, name: string): Promise<void> {
  const box = (await panel.boundingBox())!
  const files: string[] = []
  for (const f of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
    await page.evaluate((t) => {
      for (const a of document.getAnimations().filter((x) => x.id === 'card-motion'))
        a.currentTime = Math.min(t, Number(a.effect?.getComputedTiming().duration) || 0)
    }, f * dur)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))))
    const file = join(OUT!, `${name}-${Math.round(f * 100)}.png`)
    await page.screenshot({ path: file, clip: { ...box, height: Math.min(box.height, 820) } })
    files.push(file)
  }
  await page.evaluate(() => {
    for (const a of document.getAnimations().filter((x) => x.id === 'card-motion')) a.finish()
  })
  execFileSync(
    'python3',
    [
      '-E',
      '-c',
      `import sys
from PIL import Image
ims=[Image.open(p).convert('RGB') for p in sys.argv[2:]]
w=sum(i.width for i in ims)+12*(len(ims)-1); h=max(i.height for i in ims)
out=Image.new('RGB',(w,h),(128,128,128)); x=0
for i in ims: out.paste(i,(x,0)); x+=i.width+12
out.save(sys.argv[1])
for p in sys.argv[2:]:
  import os; os.remove(p)`,
      join(OUT!, `${name}.png`),
      ...files
    ],
    { cwd: OUT }
  )
}

test('real data: cards appear, glide to a new order and leave', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-motion-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-motion-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(OUT!, { recursive: true })
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const ws = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      return tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!.id
    }, PROJECT)

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const cards = panel.locator('[data-testid=conductor-session]')
    await expect(cards.first()).toBeVisible({ timeout: 30_000 })
    // The first load does not animate.
    expect(
      await page.evaluate(
        () => document.getAnimations().filter((x) => x.id === 'card-motion').length
      )
    ).toBe(0)
    const n = await cards.count()
    console.log('CARDS', n)
    expect(n).toBeGreaterThan(5)
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const order = (): Promise<string[]> =>
      cards.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.chat!))

    await holdMotion(page)
    for (const dark of [false, true]) {
      const tag = dark ? 'dark' : 'light'
      await theme(dark)
      await page.waitForTimeout(400)

      // Order change: an agent near the top marked done sinks, a done one marked not done rises.
      const states = await cards.evaluateAll((els) =>
        els.map((e) => ({
          id: (e as HTMLElement).dataset.chat!,
          st: (e as HTMLElement).dataset.state!
        }))
      )
      const sink = states.find((s) => s.st === 'waiting' || s.st === 'working')
      const rise = states.find((s) => s.st === 'done')
      expect(sink, 'a waiting or working agent near the top').toBeTruthy()
      // The part of the list that moves, in view.
      await panel
        .locator(`[data-chat="${sink!.id}"]`)
        .evaluate((e) => e.scrollIntoView({ block: 'start' }))
      await page.waitForTimeout(300)
      const was = await order()
      await page.evaluate(
        async ({ ws, sink, rise }) => {
          await window.cove.conductorMark(ws, sink, 'done')
          if (rise) await window.cove.conductorMark(ws, rise, 'idle')
        },
        { ws, sink: sink!.id, rise: rise?.id ?? '' }
      )
      await expect.poll(order, { timeout: 20_000 }).not.toEqual(was)
      console.log(
        'ORDER before',
        was.slice(0, 8).join(' '),
        '\nORDER after ',
        (await order()).slice(0, 8).join(' ')
      )
      const dur = await catchMotion(page)
      const moving = await page.evaluate(
        () => document.getAnimations().filter((x) => x.id === 'card-motion').length
      )
      console.log(`ORDER ${tag}: ${moving} cards gliding, ${dur} ms`)
      expect(moving).toBeGreaterThan(1)
      expect(await order()).not.toEqual(was)
      await strip(page, panel, dur, `order-${tag}`)
      await page.waitForTimeout(400)

      // Leave (and appear): Closed swaps every card on screen. The live ones fade away (at most
      // six, only those in view), the closed ones fade in.
      await panel.evaluate((e) => e.scrollTo?.(0, 0))
      await panel
        .locator('[data-testid=conductor-session]')
        .first()
        .evaluate((e) => e.scrollIntoView({ block: 'start' }))
      await page.waitForTimeout(300)
      await panel.getByTestId('conductor-filter-closed').click()
      const leaveDur = await catchMotion(page)
      const ghosts = await page.locator('.cr.cm-ghost').count()
      console.log(`LEAVE ${tag}: ${ghosts} ghosts, ${leaveDur} ms`)
      expect(ghosts).toBeGreaterThan(0)
      expect(ghosts).toBeLessThanOrEqual(6)
      expect(
        await page.locator('.cr.cm-ghost [data-testid], .cr.cm-ghost[data-testid]').count()
      ).toBe(0)
      await strip(page, panel, leaveDur, `to-closed-${tag}`)
      await expect(page.locator('.cr.cm-ghost')).toHaveCount(0)
      await page.waitForTimeout(300)

      // Appear: back to Active, the live cards fade and slide in again.
      await panel.getByTestId('conductor-filter-active').click()
      const appearDur = await catchMotion(page)
      console.log(`APPEAR ${tag}: ${appearDur} ms`)
      await strip(page, panel, appearDur, `to-active-${tag}`)
      await page.waitForTimeout(400)
    }
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
    rmSync(fake, { recursive: true, force: true })
  }
})
