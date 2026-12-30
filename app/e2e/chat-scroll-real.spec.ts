import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Scrolling an opened agent's chat with the wheel moves the text by what the wheel asked for, frame by
 * frame, up and down, over rows seen before too (2026-12-30: the text leapt 500 px in one frame).
 *
 * Runs on a COPY of the real stores; every agent CLI is a stand-in that exits, so nothing in the copy wakes.
 * COVE_PERF_DATA = a clone of a data_copy folder, SCROLL_PROJECT / SCROLL_AGENT = words in the Conductor's row
 * and in the agent's card, SCROLL_OUT = folder for the numbers and pictures, COVE_APP_OUT = another build.
 */
const DATA = process.env.COVE_PERF_DATA
const PROJECT = process.env.SCROLL_PROJECT
const AGENT = process.env.SCROLL_AGENT
const OUT = process.env.SCROLL_OUT
const LABEL = process.env.SCROLL_LABEL ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const STEP = 60

test.skip(!DATA || !PROJECT || !AGENT || !OUT, 'set COVE_PERF_DATA, SCROLL_PROJECT, SCROLL_AGENT, SCROLL_OUT')

type Frame = { t: number; top: number; rows: Record<string, [number, number]> }

test('real data: the wheel moves the chat by what it asked for', async () => {
  test.setTimeout(300_000)
  const home = mkdtempSync(join(tmpdir(), 'cove-scroll-home-'))
  const fake = join(home, '.local', 'bin')
  mkdirSync(fake, { recursive: true })
  mkdirSync(OUT!, { recursive: true })
  for (const bin of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, bin), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fake, bin), 0o755)
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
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
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 1050))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT! })
      .first()
      .locator('.sidebar-conductor-name')
      .click({ timeout: 30_000 })
    const card = page.getByTestId('conductor-session').filter({ visible: true, hasText: AGENT! }).first()
    await card.locator('.cr-open').first().click({ timeout: 30_000 })
    const scroller = page.locator('[data-testid=agent-docked-chat] .easy-scroll').filter({ visible: true })
    await expect(scroller).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(4000)
    const box = (await scroller.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)

    await scroller.evaluate((el) => {
      const w = window as unknown as { __frames: Frame[]; __sizes: string[] }
      w.__frames = []
      w.__sizes = []
      const t0 = performance.now()
      const last = new Map<string, number>()
      const look = (): void => {
        const rows: Record<string, [number, number]> = {}
        const y = el.getBoundingClientRect().top
        for (const r of el.querySelectorAll<HTMLElement>('.easy-vrow')) {
          const b = r.getBoundingClientRect()
          const i = r.dataset.index!
          rows[i] = [Math.round(b.top - y), Math.round(b.height)]
          const h = Math.round(b.height)
          if (last.has(i) && last.get(i) !== h)
            w.__sizes.push(`${Math.round(performance.now() - t0)}ms row ${i} ${last.get(i)} -> ${h} top=${Math.round(b.top - y)}: ${(r.textContent ?? '').length} chars, ${r.querySelectorAll('img').length} img`)
          last.set(i, h)
        }
        w.__frames.push({ t: Math.round(performance.now() - t0), top: Math.round(el.scrollTop), rows })
      }
      const loop = (): void => {
        const c = new MessageChannel()
        c.port1.onmessage = look
        c.port2.postMessage(0)
        requestAnimationFrame(loop)
      }
      requestAnimationFrame(loop)
    })

    const wheel = async (dir: 1 | -1, n: number): Promise<void> => {
      for (let i = 0; i < n; i++) {
        await page.mouse.wheel(0, dir * STEP)
        await page.waitForTimeout(8)
      }
      await page.waitForTimeout(400)
    }
    // Far enough that rows leave the page and come back: a row coming back is where it leapt.
    for (const [dir, n] of [[-1, 260], [1, 200], [-1, 200], [1, 260], [-1, 260]] as const) await wheel(dir, n)

    const { frames, sizes } = await page.evaluate(() => {
      const w = window as unknown as { __frames: Frame[]; __sizes: string[] }
      return { frames: w.__frames, sizes: w.__sizes }
    })
    // How far the rows on screen in both frames moved: they all move together.
    const jumps: string[] = []
    const moves: number[] = []
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1]
      const b = frames[i]
      const shared = Object.keys(b.rows).filter((k) => a.rows[k] && a.rows[k][0] < box.height && a.rows[k][0] + a.rows[k][1] > 0)
      if (!shared.length) {
        jumps.push(`${b.t}ms: no row in common (scrollTop ${a.top} -> ${b.top})`)
        continue
      }
      const d = b.rows[shared[0]][0] - a.rows[shared[0]][0]
      moves.push(d)
      if (Math.abs(d) > STEP * 4) jumps.push(`${b.t}ms: moved ${d} (row ${shared[0]}, scrollTop ${a.top} -> ${b.top}, ${b.t - a.t}ms)`)
    }
    const gaps = frames.slice(1).map((f, i) => f.t - frames[i].t).sort((a, b) => a - b)
    const frameMs = { median: gaps[gaps.length >> 1], p99: gaps[Math.floor(gaps.length * 0.99)], worst: gaps.at(-1), over50: gaps.filter((g) => g > 50).length }
    const report = { frames: frames.length, frameMs, jumps, biggest: Math.max(...moves.map(Math.abs)), sizes }
    writeFileSync(join(OUT!, `scroll-${LABEL}.json`), JSON.stringify(report, null, 1))
    console.log(JSON.stringify(report, null, 1).slice(0, 6000))
    for (const theme of ['light', 'dark']) {
      await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d), theme)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT!, `scroll-${LABEL}-${theme}.png`) })
    }
    expect(jumps).toEqual([])
  } finally {
    await app.close()
  }
})
