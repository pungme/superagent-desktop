import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * "It should act like taps. You know, it should be clear to the user which one is currently selected."
 * (2026-12-25): the open pane's toolbar button reads as the selected tab, on a COPY of the real stores.
 * Pictures of every state in light and dark, and the numbers behind "at once": how far each button's
 * fill and glyph stand off the bar. Every agent CLI is a stand-in: the copy's agents must never wake.
 * Clicks are DOM clicks and hover / focus are forced styles, so no pointer rests on a button unasked.
 *
 * COVE_PERF_DATA = a CLONE of a data_copy folder, LOOK_SHOTS = where the pictures go, LOOK_LABEL names
 * them ('before' only takes them, for a build without the change).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LOOK_SHOTS
const LABEL = process.env.LOOK_LABEL ?? 'after'
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and LOOK_SHOTS')

type Tab = 'files' | 'board' | 'term' | 'browser'
type Look = { fill: number; glyph: number; pressed: string | null; name: string | null }

/** Each button's fill against the bar and glyph against its fill, as contrast ratios (1 = none). */
const looks = (page: Page): Promise<Record<string, Look>> =>
  page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const over = (stack: string[]): number => {
      ctx.clearRect(0, 0, 1, 1)
      for (const c of stack) {
        ctx.fillStyle = c
        ctx.fillRect(0, 0, 1, 1)
      }
      const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (a: number, b: number): number =>
      Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100
    const bar = getComputedStyle(document.documentElement).getPropertyValue('--bg-content').trim()
    const out: Record<string, Look> = {}
    for (const b of document.querySelectorAll('.workspace-toolbar [data-tab]')) {
      if (!(b as HTMLElement).getBoundingClientRect().width) continue
      const s = getComputedStyle(b)
      out[b.getAttribute('data-tab')!] = {
        fill: ratio(over([bar, s.backgroundColor]), over([bar])),
        glyph: ratio(over([bar, s.backgroundColor, s.color]), over([bar, s.backgroundColor])),
        pressed: b.getAttribute('aria-pressed'),
        name: b.getAttribute('aria-label')
      }
    }
    return out
  })

test('real data: the open pane’s button reads as the selected tab', async () => {
  test.setTimeout(240_000)
  const home = mkdtempSync(join(tmpdir(), 'cove-look-home-'))
  const fake = join(home, '.local', 'bin')
  mkdirSync(fake, { recursive: true })
  for (const bin of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, bin), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fake, bin), 0o755)
  }
  mkdirSync(OUT!, { recursive: true })
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', entry],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_AGY_BIN: join(fake, 'agy'),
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
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setSize(x, y),
        [w, h]
      )
    await size(1440, 900)
    await page.reload()
    const bar = page.locator('.workspace-toolbar:visible').first()
    const sel = (t: Tab): string => `[data-tab="${t}"]`
    const click = (t: Tab, altKey = false): Promise<void> =>
      bar.locator(sel(t)).dispatchEvent('click', { altKey })
    await expect(bar.locator(sel('term'))).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(1500)
    const pressed = async (): Promise<string[]> =>
      Object.entries(await looks(page))
        .filter(([, l]) => l.pressed === 'true')
        .map(([t]) => t)
    // From nothing open.
    for (let i = 0; i < 4 && (await pressed()).length; i++) await click((await pressed())[0] as Tab)
    await expect.poll(pressed).toEqual([])

    // Hover and keyboard focus as forced styles.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const force = async (t: Tab, forcedPseudoClasses: string[]): Promise<void> => {
      const { root } = await cdp.send('DOM.getDocument')
      const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
        nodeId: root.nodeId,
        selector: `.workspace-toolbar ${sel(t)}`
      })
      for (const nodeId of nodeIds)
        await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses })
    }

    const shoot = async (name: string, whole = false): Promise<Record<string, Look>[]> => {
      const seen: Record<string, Look>[] = []
      for (const mode of ['light', 'dark']) {
        await page.evaluate((m) => document.documentElement.setAttribute('data-theme', m), mode)
        await page.waitForTimeout(500)
        const path = join(OUT!, `${LABEL}-${name}-${mode}.png`)
        const b = (await bar.boundingBox())!
        const clip = { x: b.x, y: b.y, width: Math.min(420, b.width), height: 130 }
        await page.screenshot(whole ? { path } : { path, clip })
        const l = await looks(page)
        seen.push(l)
        console.log(name, mode, JSON.stringify(l))
      }
      return seen
    }
    /** The open panes' buttons stand off the bar; the rest stay quiet, hovered too. */
    const clear = (seen: Record<string, Look>[], front: Tab | null, beside?: Tab): void => {
      if (LABEL === 'before') return
      for (const l of seen)
        for (const [t, v] of Object.entries(l)) {
          expect(v.name, `${t} has a name`).toBeTruthy()
          expect(v.pressed, `${t} pressed`).toBe(String(t === front || t === beside))
          if (t === front) expect(v.fill, `${t} fill`).toBeGreaterThan(1.3)
          if (t === front || t === beside) expect(v.glyph, `${t} glyph`).toBeGreaterThan(7)
          // Hovered, a closed one is still less than half as strong as the selected one.
          else if (front) expect(v.fill - 1, `${t} fill`).toBeLessThan((l[front].fill - 1) / 2)
          else expect(v.fill, `${t} fill`).toBe(1)
        }
    }

    clear(await shoot('none'), null)
    // The view in the person's picture: the terminal, with its tab row under the bar.
    await click('term')
    await expect(page.getByTestId('terminal-pane').filter({ visible: true })).toBeVisible()
    clear(await shoot('terminal'), 'term')
    clear(await shoot('terminal-window', true), 'term')
    for (const [state, pseudo] of [
      ['hover', ['hover']],
      ['focus', ['focus', 'focus-visible']]
    ] as const) {
      await force('board', [...pseudo])
      clear(await shoot(`${state}-other`), 'term')
      await force('board', [])
      await force('term', [...pseudo])
      clear(await shoot(`${state}-selected`), 'term')
      await force('term', [])
    }

    await click('board', true)
    await expect.poll(pressed).toEqual(['board', 'term'])
    clear(await shoot('two-panes'), 'term', 'board')
    await click('board', true)
    await expect.poll(pressed).toEqual(['term'])
    await size(900, 640)
    await page.waitForTimeout(600)
    clear(await shoot('narrow', true), 'term')
    await size(1440, 900)
    for (const t of ['files', 'board', 'browser'] as Tab[]) {
      await click(t)
      await expect.poll(pressed).toEqual([t])
      clear(await shoot(t), t)
    }
  } finally {
    await app.close()
  }
})
