import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import DATA from './_catalog-data.cjs'
import { begin, field, HAND, panel, told, type Plan, type Step } from './_app-start'
import { inApp, shoot } from './_user-apps'

/**
 * Ready apps from their one button to the result, and stopped by a used up allowance: at first, half way,
 * finished, failed. Made-up entries, a stand-in agent. READY_SHOTS=<folder> takes the pictures, also dark and narrow.
 */
const SHOTS = process.env.READY_SHOTS
const put = (ms: number, say: string, lists: object, doing?: string): Step => [ms, HAND, { say, put: lists, ...(doing ? { doing } : {}) }]
interface App { words: string; button: string; when: string; half: string; whole: string; rest: string; first: Step[]; then: Step[]; say: string }
const { bills: b, 'bug-triage': t, 'monday-report': m } = DATA as Record<string, Record<string, Record<string, unknown>[]>>
const APPS: Record<string, App> = {
  bills: {
    words: '~/Documents/Invoices', button: 'Read them', when: 'Read these invoices', half: 'Office rent', whole: 'Hosting went up', rest: 'Accountant',
    first: [[300, 'Read', { file_path: '/x/invoice-2214.pdf' }], put(700, 'The first', { folders: b.folders, bills: b.bills.slice(0, 3).map((x) => ({ ...x, paid: undefined })) }, 'Reading hosting-december.pdf')],
    then: [put(300, 'The rest', { bills: b.bills.slice(3, 8).map((x) => ({ ...x, paid: undefined })), finds: b.finds })],
    say: 'Eight bills are in. Studio Kern is four days late, and Hosting costs more than it did.'
  },
  'bug-triage': {
    words: '~/Downloads/support-inbox.csv', button: 'Sort them', when: 'Sort these bug reports', half: 'The app forgets the basket', whole: 'Dark mode: grey text on grey', rest: 'Dark mode',
    first: [[300, 'Read', { file_path: '/x/support-inbox.csv' }], put(700, 'The first', { places: t.places, bugs: t.bugs.slice(0, 1), reports: t.reports.filter((r) => r.bug === 'b1').slice(0, 4) }, 'Sorting the reports about paying')],
    then: [put(300, 'The rest', { bugs: t.bugs.slice(1), reports: t.reports.filter((r) => r.bug !== 'b1') })],
    say: 'Fix the lost basket first: most reports are about it, and all since 4.2.'
  },
  'monday-report': {
    words: 'Refunds start next week', button: 'Write my report', when: 'Write my Monday report', half: 'Not read yet', whole: '1,284', rest: '1,284',
    first: [[300, 'Bash', { command: 'git log' }], put(700, 'The page', { reports: [{ id: m.reports[1].id, line: 'Paying works again on every phone.' }], sources: m.sources.map((s) => ({ ...s, read: undefined, note: undefined })) }, 'Reading Shop')],
    then: [put(300, 'All of it', { lines: m.lines, sources: m.sources, reports: [m.reports[1]] })],
    say: 'Paying works again on every phone. The help desk could not be read: it asks for a sign-in.'
  }
}
const LOOKS: { theme: 'light' | 'dark'; narrow?: true }[] = SHOTS ? [{ theme: 'light' }, { theme: 'dark' }, { theme: 'light', narrow: true }] : [{ theme: 'light' }]

for (const [app, a] of Object.entries(APPS))
  for (const { theme, narrow } of LOOKS)
    for (const ends of ['finished', 'failed'] as const)
      test(`${app}: one press, half way, ${ends} (${narrow ? 'narrow' : theme})`, async () => {
        test.setTimeout(90_000)
        const plan: Plan = ends === 'finished' ? { when: a.when, steps: [...a.first, [4500, 'Read', { file_path: '/x/more.csv' }], ...a.then], last: 700, say: a.say } : { when: a.when, steps: a.first, last: 1500, end: 'limit' }
        const run = await begin(app, [plan], undefined, { theme, commits: 3 })
        const { page, r } = run
        const text = async (): Promise<string> => String(await inApp(run.run.app, run.id, 'document.body.innerText'))
        const shot = async (n: string, id: string | null = run.id): Promise<void> => {
          if (!SHOTS) return
          mkdirSync(SHOTS, { recursive: true })
          await page.waitForTimeout(500)
          await shoot(run.run.app, page, id, join(SHOTS, `${app}-${n}-${narrow ? 'narrow' : theme}.png`))
        }
        try {
          if (narrow) await run.run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 760))
          if (ends === 'finished') await shot('1-first', null)
          await field(page).fill(a.words)
          await panel(page).getByRole('button', { name: a.button }).click()
          const working = page.getByTestId('app-working')
          await expect(working).toBeVisible({ timeout: 20_000 })
          await expect.poll(text, { timeout: 20_000 }).toContain(a.half)
          expect(told(r)).toHaveLength(1)
          expect(told(r)[0]).toContain(a.words)
          if (ends === 'finished') {
            // Real entries, and what it is at, while it still works.
            await expect(working).toBeVisible()
            expect(await text()).not.toContain(a.rest)
            await shot('2-half-way')
            await expect(panel(page)).toHaveAttribute('data-state', 'last', { timeout: 30_000 })
            await expect(panel(page)).toContainText(a.say.split('. ')[0])
            await expect.poll(text).toContain(a.whole)
            await shot('3-finished')
          } else {
            await expect(panel(page)).toHaveAttribute('data-state', 'trouble', { timeout: 30_000 })
            await expect(panel(page).getByRole('alert')).toContainText('used up its allowance')
            // What was found stays.
            expect(await text()).toContain(a.half)
            await shot('4-failed')
          }
          expect(await text()).not.toMatch(/undefined|NaN|\[object|Say in the chat/)
        } finally {
          await run.close()
        }
      })
