// How long one full loop of the landing hero shows the Conductor as its main view.
// Its main view: Main and the agents, with no page open beside them (the agents and the sidebar's cards stay visible then too).
// Run: node scripts/measure-landing-hero.mjs [docs-dir]
import { chromium } from 'playwright-core'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const docs = resolve(process.argv[2] || resolve(import.meta.dirname, '../../docs'))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
try {
  await Promise.all([1440, 390].map(async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 1700 } })
    await page.route(/^https?:/, (r) => r.abort())
    await page.goto(pathToFileURL(resolve(docs, 'index.html')).href)
    // Real time, no fake clock: from one opening of the story to the next.
    const spans = await page.evaluate(() => new Promise((done) => {
      const mock = document.querySelector('.mock'), marks = []
      let last = ''
      const look = () => {
        const step = mock.dataset.step, main = !document.querySelector('.hl-mac').shadowRoot.querySelector('.hl-side-page'), key = step + main
        if (key !== last) {
          marks.push({ t: performance.now(), step, main }); last = key
          const starts = marks.filter((m, i) => m.step === 'jobs' && (!i || marks[i - 1].step !== 'jobs'))
          if (starts.length === 2) return done(marks.slice(marks.indexOf(starts[0])))
        }
        requestAnimationFrame(look)
      }
      look()
    }))
    const total = spans.at(-1).t - spans[0].t
    let main = 0, away = 0, longest = 0
    spans.slice(0, -1).forEach((s, i) => { const d = spans[i + 1].t - s.t; if (s.main) { main += d; away = 0 } else { away += d; longest = Math.max(longest, away) } })
    const sec = (ms) => (ms / 1000).toFixed(1)
    console.log(`${width}px: loop ${sec(total)} s, Conductor is the main view ${sec(main)} s (${Math.round(main / total * 100)}%), longest stretch without it ${sec(longest)} s`)
    await page.close()
  }))
} finally { await browser.close() }
