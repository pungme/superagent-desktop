import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { startDecisions } from './decisions-app'

/**
 * One question with all it can carry: what the answer covers ("For: …"), the plain summary and a picture for each
 * option. On a clone of real stores (COVE_PERF_DATA), made-up question and pictures; DECISIONS_SHOTS=<dir> takes
 * pictures, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
test.skip(!DATA, 'set COVE_PERF_DATA')

const QUESTION = 'Should `PriceTable` on feat/pricing (1a2b3c4) use the two-column grid or the stacked list below 900 px?'
const SCOPE = 'commit 1a2b3c4 on feat/pricing, the pricing page on the test site, build only'
const PLAIN = 'This decides how the prices look on a small window. Side by side shows both plans at once, and I recommend it. Stacked is easier to read but needs scrolling. Either can be changed later.'
const OPTIONS = [
  { label: 'Side by side', hint: 'Both plans at once. Recommended.' },
  { label: 'Stacked', hint: 'One under the other' }
]

function picture(file: string, hue: number, boxes: [number, number, number, number][]): void {
  const plans = boxes
    .map(([x, y, w, h], i) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="18" fill="hsl(${hue},45%,86%)"/><text x="${x + 40}" y="${y + 80}" font-size="48" fill="#333">${['Basic', 'Plus'][i]}</text>`)
    .join('')
  writeFileSync(
    `${file}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="900" font-family="Helvetica"><rect width="1440" height="900" fill="#fff"/><rect width="1440" height="130" fill="hsl(${hue},55%,45%)"/><text x="60" y="85" font-size="54" fill="#fff">Prices</text>${plans}</svg>`
  )
  execFileSync('/usr/bin/sips', ['-s', 'format', 'png', `${file}.svg`, '--out', file], { stdio: 'ignore' })
}

test('real data: what it covers, the plain words and the pictures stand together', async () => {
  test.setTimeout(180_000)
  const d = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page, agents, shoot } = d
  const dir = join(d.home, 'pictures')
  mkdirSync(dir, { recursive: true })
  const [side, stacked] = [join(dir, 'side.png'), join(dir, 'stacked.png')]
  picture(side, 210, [[60, 190, 640, 640], [740, 190, 640, 640]])
  picture(stacked, 20, [[60, 190, 1320, 300], [60, 530, 1320, 300]])
  const card = page.locator('[data-testid="conductor-escalations"]:visible')
  const scope = card.locator('.easy-choices-scope')
  const asks = (ask: object, pictures: string): object[] => [
    { type: 'text', text: `The drawings are ready.\n\n${pictures}\n\n\`\`\`ask\n${JSON.stringify(ask)}\n\`\`\`` },
    { type: 'tool_use', id: `t${Math.random()}`, name: 'mcp__cove-browser__agent_status', input: { state: 'needs_you', summary: 'Pick one', ask } },
    { type: 'text', text: 'Pick one above.' }
  ]
  const ASK = { question: QUESTION, scope: SCOPE, plain: PLAIN, options: OPTIONS }
  try {
    await d.show(d.main)
    await d.turn(agents[0], asks(ASK, `![Side by side](${side})\n![Stacked](${stacked})`))
    await expect(card.locator('.ask-img-frame.ready')).toHaveCount(2, { timeout: 30_000 })
    await page.waitForTimeout(1200)
    const inOrder = async (): Promise<void> => {
      await expect(card.getByTestId('decision-plain-text')).toHaveText(PLAIN)
      await expect(card.getByTestId('decision-original')).toHaveText(QUESTION)
      await expect(scope).toHaveText(`For: ${SCOPE}`)
      // Outside the summary's block and anything that folds, nothing of it cut, between the question and the choices.
      expect(await scope.evaluate((el) => [!!el.closest('.dec-plain, details, [aria-expanded]'), el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth])).toEqual([false, 0, 0])
      const [q, s, c] = await Promise.all([card.getByTestId('decision-original'), scope, card.locator('.easy-choice').first()].map(async (l) => (await l.boundingBox())!))
      expect(q.y + q.height).toBeLessThanOrEqual(s.y + 0.5)
      expect(s.y + s.height).toBeLessThanOrEqual(c.y + 0.5)
      // The choices as written, in their order, none picked.
      expect(await card.locator('.easy-choice-label').allTextContents()).toEqual([...OPTIONS.map((o) => o.label), 'Other…'])
      await expect(card.locator('.easy-choice.on')).toHaveCount(0)
    }
    await inOrder()
    await shoot('1-window')
    await shoot('2-card', card)
    await d.size(820, 900)
    await inOrder()
    await shoot('3-narrow', card)
    await d.size(1440, 900)

    // The same words about another commit are another question: the first one's pictures do not come along.
    const next = 'commit 9f8e7d6 on feat/pricing, the pricing page on the test site, build only'
    await d.turn(agents[0], asks({ ...ASK, scope: next }, ''))
    await expect(scope).toHaveText(`For: ${next}`, { timeout: 30_000 })
    await page.waitForTimeout(1200)
    await expect(card.getByTestId('ask-image')).toHaveCount(0)
    // Nothing of this answered anything; a click does, with the choice's own words.
    expect(d.said().filter((s) => OPTIONS.some((o) => o.label === s))).toEqual([])
    await card.locator('.easy-choice', { hasText: 'Stacked' }).click()
    await expect.poll(() => d.said().filter((s) => s === 'Stacked').length).toBe(1)
  } finally {
    await d.close()
  }
})
