import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * How long main stands still while Statistics, storage by project and a search read the whole store, on
 * a COPY of the person's real stores. Every agent CLI is a stand-in, so nothing in the copy wakes.
 *
 * COVE_PERF_DATA = a CLONE of a data_copy folder, READS_OUT = a .json for the numbers and the answers
 * (compare two builds' files: the answers must be the same). COVE_APP_OUT = another build (inside app/).
 * READS_FIRST=1: only the first opening of Statistics after a start and two later ones, one line of
 * numbers added to READS_OUT; run it once per start.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.READS_OUT
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and READS_OUT')

test('real data: main goes on while the whole store is read', async () => {
  test.setTimeout(180_000)
  const home = mkdtempSync(join(tmpdir(), 'cove-reads-home-'))
  const fake = join(home, '.local', 'bin')
  mkdirSync(fake, { recursive: true })
  for (const bin of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, bin), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fake, bin), 0o755)
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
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
    await page.waitForFunction(() => !!window.cove?.eventsDashboard)
    await page.waitForTimeout(process.env.READS_FIRST ? 6_000 : 12_000) // start-up settles
    // Playwright sometimes loses an evaluate's promise ("garbage collected"): the reading is only
    // reset once it was seen, so asking again loses nothing.
    const ask = async <T>(fn: () => T): Promise<T> => {
      for (let i = 0; ; i++)
        try {
          return (await app.evaluate(fn)) as T
        } catch (e) {
          if (i >= 15 || !String(e).includes('garbage collected')) throw e
        }
    }
    await ask(() => {
      const g = globalThis as unknown as { gap: number }
      let last = performance.now()
      g.gap = 0
      const t = globalThis as unknown as { gapTimer?: NodeJS.Timeout }
      clearInterval(t.gapTimer)
      t.gapTimer = setInterval(() => {
        const now = performance.now()
        g.gap = Math.max(g.gap, now - last - 5)
        last = now
      }, 5)
    })
    const gap = async (): Promise<number> => {
      const was = await ask(() => Math.round((globalThis as unknown as { gap: number }).gap))
      await ask(() => void ((globalThis as unknown as { gap: number }).gap = 0))
      return was
    }
    if (process.env.READS_FIRST) {
      const line: number[][] = []
      for (let i = 0; i < 3; i++) {
        await gap()
        const ms = await page.evaluate(async () => {
          const t = performance.now()
          await window.cove.eventsDashboard(14)
          return Math.round(performance.now() - t)
        })
        line.push([ms, await gap()])
        await page.waitForTimeout(200)
      }
      appendFileSync(OUT!, JSON.stringify(line) + '\n')
      return
    }
    const runs: Record<string, { answered: number[]; mainStood: number[] }> = {}
    const answers: Record<string, unknown> = {}
    for (const what of ['nothing', 'statistics', 'storage', 'search'] as const) {
      runs[what] = { answered: [], mainStood: [] }
      for (let i = 0; i < 5; i++) {
        await page.waitForTimeout(300)
        await gap()
        const r = await page.evaluate(async (w) => {
          const t = performance.now()
          const value =
            w === 'statistics'
              ? await window.cove.eventsDashboard(14)
              : w === 'storage'
                ? await window.cove.storageByProject()
                : w === 'search'
                  ? await window.cove.chatSearch('simulator', 30)
                  : await new Promise((ok) => setTimeout(() => ok(null), 1000))
          return { ms: Math.round(performance.now() - t), value }
        }, what)
        runs[what].answered.push(r.ms)
        runs[what].mainStood.push(await gap())
        answers[what] = r.value
      }
    }
    console.log(JSON.stringify(runs))
    writeFileSync(OUT!, JSON.stringify({ runs, answers }, null, 1))
    expect(answers.statistics).toBeTruthy()
    expect((answers.search as unknown[]).length).toBeGreaterThan(0)
  } finally {
    await app.close()
  }
})
