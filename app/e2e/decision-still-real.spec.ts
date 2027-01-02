import { test, expect } from '@playwright/test'
import { startDecisions } from './decisions-app'

/**
 * No answer moves once it can be given (2027-01-02): a card slides in for a moment, and its pause counts from the frame
 * that shows it, also when the window hung while it came. Every frame is written down.
 * On a clone of real stores (COVE_PERF_DATA) with made-up questions.
 */
const DATA = process.env.COVE_PERF_DATA
test.skip(!DATA, 'set COVE_PERF_DATA')

interface Frame {
  t: number
  left: number
  top: number
  /** Where the option is laid out in the card, without the slide. */
  laid: number
  wait: boolean
}

test('real data: an option stands still before it takes an answer, also in a window that hung', async () => {
  test.setTimeout(180_000)
  const d = await startDecisions({ data: DATA!, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page, agents } = d
  try {
    await d.show(d.main)
    for (const [i, hang] of [0, 500, 900].entries()) {
      await page.evaluate((ms) => {
        const w = window as unknown as { __frames: Frame[] }
        const frames: Frame[] = (w.__frames = [])
        const old = document.querySelector('.dec-pane')
        const fresh = (): HTMLElement | null => {
          const p = document.querySelector<HTMLElement>('.dec-pane')
          return p && p !== old ? p : null
        }
        const seen = new MutationObserver(() => {
          if (!fresh()) return
          seen.disconnect()
          const from = performance.now()
          while (performance.now() - from < ms);
        })
        seen.observe(document.body, { childList: true, subtree: true })
        const look = (): void => {
          const p = fresh()
          const o = p?.querySelector<HTMLElement>('.easy-choice')
          if (p && o) {
            const r = o.getBoundingClientRect()
            frames.push({ t: performance.now(), left: r.left, top: r.top, laid: o.offsetTop, wait: !!p.closest('.dec.wait') })
          }
          if (!frames.length || performance.now() - frames[0].t < 1800) requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }, hang)
      await d.ask(agents[i], { question: `Which header, round ${i + 1}?`, options: [{ label: 'The short one' }, { label: 'The tall one' }] })
      const frames = (): Promise<Frame[]> => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames)
      await expect.poll(async () => ((f) => (f.length ? f.at(-1)!.t - f[0].t : 0))(await frames()), { timeout: 40_000 }).toBeGreaterThan(1700)
      const all = await frames()
      const open = all.filter((f) => !f.wait)
      const end = all.at(-1)!
      expect(all[0].wait).toBe(true)
      expect.soft(open[0].t - all[0].t, `seen before it takes an answer, hung ${hang} ms`).toBeGreaterThan(650)
      expect.soft(open.filter((f) => f.left !== end.left || f.top !== end.top), `moved while it could be answered, hung ${hang} ms`).toEqual([])
      expect.soft(new Set(all.map((f) => f.laid)).size, `laid out once, hung ${hang} ms`).toBe(1)
      // Answered: the next one opens by itself.
      const said = d.said().length
      await page.locator('.dec .easy-choice').first().click()
      await expect.poll(() => d.said().length).toBeGreaterThan(said)
      await page.waitForTimeout(1200)
    }
  } finally {
    await d.close()
  }
})
