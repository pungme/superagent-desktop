import { test, expect, type Locator } from '@playwright/test'
import { execFileSync } from 'child_process'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { startDecisions } from './decisions-app'

/**
 * A question about something to look at shows its pictures in the decision card (2027-01-01, #892: "Something like
 * this, images should be attached no?"). On a clone of real stores (COVE_PERF_DATA) with made-up questions and
 * pictures; DECISIONS_SHOTS=<dir> takes pictures, light and dark. PICTURES_BEFORE=1 only draws, for an older build.
 */
const DATA = process.env.COVE_PERF_DATA
const BEFORE = process.env.PICTURES_BEFORE === '1'
test.skip(!DATA, 'set COVE_PERF_DATA')

/** A made-up screen as a PNG: a bar, a title and rows, so it can be seen which part of it is shown. */
function picture(file: string, w: number, h: number, hue: number, title: string): void {
  const rows = Array.from({ length: Math.floor((h - w * 0.3) / (w * 0.16)) }, (_, i) => {
    const y = w * 0.3 + i * w * 0.16
    return `<rect x="${w * 0.05}" y="${y}" width="${w * 0.9}" height="${w * 0.13}" rx="${w * 0.02}" fill="hsl(${hue},45%,${i % 2 ? 90 : 84}%)"/><text x="${w * 0.1}" y="${y + w * 0.08}" font-size="${w * 0.045}" fill="#333">Row ${i + 1}</text>`
  }).join('')
  writeFileSync(
    `${file}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="Helvetica"><rect width="${w}" height="${h}" fill="hsl(${hue},40%,97%)"/><rect width="${w}" height="${w * 0.2}" fill="hsl(${hue},55%,45%)"/><text x="${w * 0.05}" y="${w * 0.13}" font-size="${w * 0.07}" fill="#fff">${title}</text>${rows}</svg>`
  )
  execFileSync('/usr/bin/sips', ['-s', 'format', 'png', `${file}.svg`, '--out', file], { stdio: 'ignore' })
}

const CARD = {
  question: 'Which version of the card should I build?',
  next: 'I build it with a switch to hide the projects.',
  multiple: false,
  options: [
    { label: 'A: Projects', hint: 'Every busy project with its icon, name and what happens in it. Recommended.' },
    { label: 'B: Who asks first', hint: 'The project that waits longest, big, then the others as icons' },
    { label: 'C: Progress', hint: 'Two jobs with progress bars' },
    { label: 'D: The day in numbers', hint: 'Waiting, working, finished today, with icons and no names' }
  ]
}
const HEADER = {
  question: 'Which header should the pricing page get?',
  options: [
    { label: 'The short one', hint: 'One line, no picture' },
    { label: 'The tall one', hint: 'With the picture' }
  ]
}
const text = (t: string): object => ({ type: 'text', text: t })
const block = (a: object): string => '```ask\n' + JSON.stringify(a) + '\n```'
/** As an agent ends its turn: the report with its question, agent_status with the same one, a closing line. */
const asks = (pictures: string, ask: object): object[] => [
  text(`The drawings are ready.\n\n${pictures}\n\n${block(ask)}`),
  {
    type: 'tool_use',
    id: `t${Math.random()}`,
    name: 'mcp__cove-browser__agent_status',
    input: { state: 'needs_you', summary: 'Pick a version', ask }
  },
  text('Pick one above and I build it.')
]

test('real data: a question keeps its pictures, each with its option', async () => {
  test.setTimeout(300_000)
  const d = await startDecisions({
    data: DATA!,
    shots: process.env.DECISIONS_SHOTS,
    project: process.env.DECISIONS_PROJECT,
    quiet: true
  })
  const { page, agents, shoot } = d
  const dir = join(d.home, 'pictures')
  mkdirSync(dir, { recursive: true })
  const at = (n: string): string => join(dir, n)
  for (const [n, w, h, hue] of [
    ['sheet-dark.png', 1791, 3718, 230],
    ['sheet-light.png', 1791, 3718, 30],
    ['a.png', 1206, 2622, 210],
    ['b.png', 1206, 2622, 20],
    ['c.png', 1206, 2622, 130],
    ['d.png', 1206, 2622, 280],
    ['short.png', 1440, 900, 200],
    ['tall.png', 1440, 900, 340]
  ] as const)
    picture(at(n), w, h, hue, n.replace('.png', ''))
  const card = page.locator('[data-testid="conductor-escalations"]:visible')
  const pictures = card.getByTestId('ask-image')
  const label = BEFORE ? 'before' : 'after'
  const top = (l: Locator): Promise<number> => l.evaluate((el) => (el as HTMLElement).offsetTop)
  /** The pictures have arrived, and no option moved since the card was first drawn. */
  const open = async (who: string, turn: object[], n: number): Promise<void> => {
    await d.turn(who, turn)
    const first = card.locator('.easy-choice').first()
    await expect(first).toBeVisible({ timeout: 30_000 })
    if (BEFORE) return void (await page.waitForTimeout(2500))
    await expect(pictures).toHaveCount(n)
    const was = await top(first)
    await expect(card.locator('.ask-img-frame.ready')).toHaveCount(n, { timeout: 15_000 })
    expect(Math.abs((await top(first)) - was)).toBeLessThan(2)
    // The card's pause is over and the pictures have faded in.
    await page.waitForTimeout(1200)
  }
  const answer = async (name: string): Promise<void> => {
    await page.waitForTimeout(900)
    await card.locator('.easy-choice', { hasText: name }).click()
    await expect.poll(() => d.said().filter((s) => s === name).length).toBe(1)
    await page.waitForTimeout(1200)
  }
  try {
    await d.show(d.main)
    // #892's own shape: two long sheets with all four versions on them, above the options.
    await open(
      agents[0],
      asks(`![A to D, dark](${at('sheet-dark.png')})\n![A to D, light](${at('sheet-light.png')})`, CARD),
      2
    )
    await shoot(`${label}-mac-1-sheets`)
    if (!BEFORE) {
      await expect(card.locator('.ask-img-all')).toHaveCount(2)
      await pictures.first().click()
      const viewer = page.getByTestId('lightbox')
      await expect(viewer).toHaveCount(1)
      await page.waitForTimeout(800)
      await shoot(`${label}-mac-2-enlarged`)
      await viewer.getByRole('button', { name: 'Close' }).click()
      await expect(viewer).toHaveCount(0)
      // Looking answered nothing.
      await expect(card.locator('.easy-choice').first()).toBeVisible()
      expect(d.said().filter((s) => /^[A-D]: /.test(s))).toEqual([])
    }
    await answer('D: The day in numbers')

    // One phone screen for each option.
    const each = CARD.options.map((o, i) => `![${o.label}](${at('abcd'[i] + '.png')})`).join('\n')
    await open(agents[1], asks(each, CARD), 4)
    await shoot(`${label}-mac-3-each-option`)
    if (!BEFORE) {
      expect(
        await card
          .locator('.easy-choice-cell')
          .evaluateAll((l) =>
            l.map(
              (c) =>
                `${c.querySelector('[data-src]')?.getAttribute('data-src')?.slice(-5)} ${c.querySelector('.easy-choice-label')?.textContent?.[0]}`
            )
          )
      ).toEqual(['a.png A', 'b.png B', 'c.png C', 'd.png D'])
      await d.size(900, 800)
      await page.waitForTimeout(600)
      await shoot(`${label}-mac-4-narrow`)
      // Nothing runs out of the card.
      const box = (await card.boundingBox())!
      for (const b of await card.locator('.easy-choice, .ask-img-frame').all()) {
        const r = (await b.boundingBox())!
        expect(r.x).toBeGreaterThanOrEqual(box.x - 0.5)
        expect(r.x + r.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
      }
      await d.size(1440, 900)
    }
    await answer('B: Who asks first')

    // Wide pictures, one for each of two.
    await open(agents[2], asks(`![The tall one](${at('tall.png')})\n![The short one](${at('short.png')})`, HEADER), 2)
    await shoot(`${label}-mac-5-two-wide`)
    await answer('The short one')

    // The next question has none: no older picture comes along.
    await d.turn(agents[2], asks('', { question: 'Merge it into main?', options: [{ label: 'Merge' }, { label: 'Not yet' }] }))
    await expect(card).toContainText('Merge it into main?', { timeout: 30_000 })
    await page.waitForTimeout(1000)
    await expect(pictures).toHaveCount(0)
  } finally {
    await d.close()
  }
})
