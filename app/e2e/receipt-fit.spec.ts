import { chromium, expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Every routing receipt (Started, Sent, Merged, Closed, Renamed, failed …) is the same `.easy-receipt`
// markup, so one stylesheet rule keeps all of them inside the message column. This renders each kind
// with a very long title and brief in narrow columns and checks that none is wider than its column.
const css =
  readFileSync(join(__dirname, '../src/renderer/src/assets/main.css'), 'utf8') +
  readFileSync(join(__dirname, '../src/renderer/src/components/agent-ref.css'), 'utf8')
const LONG =
  'Moving WePush Repos to GitHub and the integration of AppsFlyer into the iOS app and more'
const BRIEF =
  'Design task in the Superagent desktop app (repo /Users/pungme/HOBBY/superagent/superagent-desktop/app). Read CLAUDE.md first and then the whole file list'
const KINDS: [string, string, string][] = [
  ['new', '✦', 'Started'],
  ['sent', '↳', 'Sent to'],
  ['merged', '⇄', 'Merged'],
  ['closed', '✕', 'Closed'],
  ['renamed', '✎', 'Renamed'],
  ['watching', '◔', 'Watching'],
  ['deleted', '🗑', 'Deleted'],
  ['promise', '✓', 'Promise noted'],
  ['failed', '', 'Not sent']
]
const receipt = (kind: string, mark: string, word: string): string => `
  <span class="easy-receipt ${kind}" data-testid="receipt">
    <span class="easy-receipt-head">
      <span class="easy-receipt-mark">${mark}</span><span class="easy-receipt-word">${word}</span>
      <button class="easy-receipt-agent"><span class="ar-pill keyed backend easy-receipt-ref">WD-404</span>
      <span class="easy-receipt-title">${LONG}</span></button>
    </span>
    <button class="easy-receipt-preview">${BRIEF}</button>
  </span>`

for (const width of [420, 300, 230]) {
  for (const shape of ['group', 'lone']) {
    test(`receipts fit a ${width}px column (${shape})`, async () => {
      const browser = await chromium.launch()
      const page = await browser.newPage({ viewport: { width, height: 900 } })
      const all = KINDS.map(([k, m, w]) => receipt(k, m, w)).join('')
      const inner =
        shape === 'group'
          ? `<div class="easy-toolgroup"><div class="easy-receipts">${all}</div></div>`
          : KINDS.map(([k, m, w]) => `<div class="easy-tools">${receipt(k, m, w)}</div>`).join('')
      await page.setContent(
        `<style>${css}</style><body><div id="col" class="easy-vrow" style="width:${width - 40}px">${inner}</div></body>`
      )
      const bad = await page.evaluate(() => {
        const col = document.getElementById('col')!.getBoundingClientRect()
        return [...document.querySelectorAll<HTMLElement>('.easy-receipt')]
          .map((el) => {
            const r = el.getBoundingClientRect()
            return {
              kind: el.className,
              right: r.right - col.right,
              over: el.scrollWidth - el.clientWidth
            }
          })
          .filter((x) => x.right > 0.5 || x.over > 1)
      })
      await browser.close()
      expect(bad).toEqual([])
    })
  }
}
