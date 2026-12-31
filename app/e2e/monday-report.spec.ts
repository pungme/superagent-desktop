import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { begin, field, HAND, panel, told, type Plan, type Step } from './_app-start'
import { inApp, shoot } from './_user-apps'
const { 'monday-report': DATA } = require('./_catalog-data.cjs')

/** Monday report: one press on what is ticked already starts it; its lines come in source by source. MONDAY_SHOTS=<folder> takes pictures. */
const SHOTS = process.env.MONDAY_SHOTS
const put = (ms: number, say: string, lists: object, doing?: string): Step => [ms, HAND, { say, put: lists, ...(doing ? { doing } : {}) }]
const by = (source: string): object[] => DATA.lines.filter((l: { source: string; kind: string }) => l.source === source && l.kind !== 'number')
const report = DATA.reports[1]
const unread = DATA.sources.map((s: object) => ({ ...s, read: undefined, note: undefined }))
const PLAN: Plan[] = [
  {
    when: 'Write my Monday report',
    steps: [
      [400, 'Bash', { command: 'git log' }],
      [2600, 'Read', { file_path: '/x/CHANGELOG.md' }],
      put(1500, 'The page', { reports: [{ id: report.id, line: 'Paying works again on every phone.' }], sources: unread }, 'Reading Shop'),
      put(600, 'Shop', { lines: by('shop'), sources: [DATA.sources[0]] }, 'Reading Courier app'),
      [3500, 'Read', { file_path: '/x/RELEASE.md' }],
      put(500, 'Courier app', { lines: by('app'), sources: [DATA.sources[1]] }),
      put(500, 'The numbers', { lines: DATA.lines.filter((l: { kind: string }) => l.kind === 'number'), sources: DATA.sources.slice(2), reports: [report] })
    ],
    last: 600,
    say: `${report.line} The help desk could not be read: it asks for a sign-in.`
  }
]
for (const theme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const))
  test(`ticked projects and one press: the report fills in, every number has its source, and it is saved as a PDF (${theme})`, async () => {
    test.setTimeout(120_000)
    const t = await begin('monday-report', PLAN, undefined, { theme, commits: 3 })
    const { page, r, run } = t
    const shot = async (n: string, id: string | null = t.id): Promise<void> => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      await shoot(run.app, page, id, join(SHOTS, `monday-${n}-${theme}.png`))
    }
    const text = (): Promise<unknown> => inApp(run.app, t.id, 'document.body.innerText')
    try {
      // Something true of the person's own, ticked already.
      const tile = page.getByRole('group', { name: 'Projects for it' }).getByRole('button').first()
      await expect(tile).toContainText('3 changes this week')
      await expect(tile).toHaveAttribute('aria-pressed', 'true')
      await shot('1-first', null)
      await field(page).fill('Refunds start next week')
      expect(told(r)).toEqual([])
      await panel(page).getByRole('button', { name: 'Write my report' }).click()
      const working = page.getByTestId('app-working')
      await expect(working).toContainText('Read CHANGELOG.md', { timeout: 20_000 })
      await shot('2-started', null)
      expect(told(r)).toEqual([expect.stringMatching(/^Write my Monday report from these:\n\nRefunds start next week\n\n\/.*proj$/)])
      await expect.poll(text, { timeout: 20_000 }).toContain('Paying with a saved card')
      await expect(working).toBeVisible()
      expect(await text()).toContain('Not read yet')
      await page.waitForTimeout(700)
      await shot('3-half-way')
      await expect(panel(page)).toHaveAttribute('data-state', 'last', { timeout: 30_000 })
      await expect.poll(text).toContain('1,284')
      expect(await text()).toContain('Not read: it asks for a sign-in')
      expect(told(r)).toHaveLength(1)
      await shot('4-finished')

      // Where a number comes from: how it was counted, and the page itself.
      await inApp(run.app, t.id, `document.querySelector('.numbers button').click()`)
      await expect(page.getByTestId('app-picked')).toContainText('https://stats.example/shop/orders')
      expect(await text()).toContain('How it was counted: Paid orders')
      await shot('5-source')

      const pdf = join(r.tmp, 'week.pdf')
      await run.app.evaluate(({ dialog, shell }, p) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as never
        shell.showItemInFolder = () => undefined
      }, pdf)
      await panel(page).getByRole('button', { name: 'Save as PDF…' }).click()
      await expect.poll(() => existsSync(pdf) && readFileSync(pdf).subarray(0, 5).toString()).toBe('%PDF-')
      expect(told(r)).toHaveLength(1)
      if (SHOTS) execFileSync('sips', ['-s', 'format', 'png', '-Z', '1800', pdf, '--out', join(SHOTS, `monday-6-pdf-${theme}.png`)])
    } finally {
      await t.close()
    }
  })
