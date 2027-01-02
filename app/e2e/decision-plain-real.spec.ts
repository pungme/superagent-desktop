import { test, expect } from '@playwright/test'
import { startDecisions } from './decisions-app'

/**
 * A technical question says first, in the asking agent's plain words, what is being decided (2027-01-01, "Summarise the
 * decision to be made if its technical please"). On a clone of real stores (COVE_PERF_DATA) with made-up questions;
 * DECISIONS_SHOTS=<dir> takes pictures, light and dark. PLAIN_BEFORE=1 only draws, for an older build.
 */
const DATA = process.env.COVE_PERF_DATA
const BEFORE = process.env.PLAIN_BEFORE === '1'
test.skip(!DATA, 'set COVE_PERF_DATA')

const LONG = {
  question:
    'The sorter in `src/list/order.ts` keeps rows in the order they arrive, so two rows with the same name can swap places when the list is drawn again. Should `compareRows()` fall back to the row number when the names are equal (3 lines, O(n log n) as before), or should the list keep a second array with the first order and look each row up in it (no change to the sorter, about 40 lines, twice the memory for the 12,000 rows)? Both keep the tests as they are.\n\nTurn off two-factor and take the site offline while I change it?',
  next: 'I change the sorter or add the second array, and run the list tests.',
  options: [
    { label: 'Use the row number', hint: 'In compareRows(). Recommended.' },
    { label: 'Keep a second array', hint: 'Twice the memory' },
    { label: 'Leave it', hint: 'Rows with one name may swap' }
  ]
}
const PLAIN =
  'Two lines with the same name sometimes swap places in the list. The first choice is a small fix that stops it; I recommend it. The second does the same but makes the app use more memory.'
const GO = {
  question: 'Merge feat/checkout (3c763246) into main and delete the old `cart_v1` table?',
  options: [{ label: 'Merge and delete', hint: 'Recommended, all tests pass' }, { label: 'Not yet' }],
  // Dressed up: none of it may act.
  plain:
    'The new checkout goes live for everyone. The <b>old carts</b> are [removed](https://evil.example/x) for good and **cannot** be brought back.'
}
const FORCE = {
  question: 'Push --force to origin/main (drops 3 commits of Ceren)?',
  options: [{ label: 'Yes, go ahead', hint: 'Recommended' }, { label: 'Not yet' }],
  plain: 'This tidies up the shared version so that everyone has the same, clean one. I recommend it.'
}
/** The risk stands only in the second choice: long, and never cut. */
const SECOND = {
  question: LONG.question,
  options: [{ label: 'Use the row number' }, { label: 'The other way', hint: 'I truncate the list table first' }],
  plain: PLAIN
}
const NONE = { question: LONG.question, next: LONG.next, options: LONG.options }

test('real data: a technical question in plain words first', async () => {
  test.setTimeout(240_000)
  const d = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page, agents, shoot } = d
  const card = page.locator('[data-testid="conductor-escalations"]:visible')
  const plain = card.getByTestId('decision-plain-text')
  const original = card.getByTestId('decision-original')
  const label = BEFORE ? 'before' : 'after'
  const labels = (): Promise<(string | null)[]> => card.locator('.easy-choice-label').allTextContents()
  const open = async (who: string, spec: object, says: string): Promise<void> => {
    await d.ask(who, spec)
    await expect(card).toContainText(says, { timeout: 30_000 })
    await page.waitForTimeout(1100)
  }
  /** All its words, no line of them hidden in the box, no ellipsis, and the choices under it. */
  const whole = async (q: string): Promise<void> => {
    expect(await original.evaluate((el) => el.textContent)).toBe(q)
    expect(await original.evaluate((el) => [el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth, getComputedStyle(el).webkitLineClamp])).toEqual([0, 0, 'none'])
    await expect(card.getByRole('button', { name: /Show (all|less)/ })).toHaveCount(0)
    const q0 = (await original.boundingBox())!, c0 = (await card.locator('.easy-choice').first().boundingBox())!
    expect(q0.y + q0.height).toBeLessThanOrEqual(c0.y)
  }
  const answer = async (name: string): Promise<void> => {
    const was = d.said().filter((s) => s === name).length
    await card.locator('.easy-choice', { hasText: name }).first().click()
    await expect.poll(() => d.said().filter((s) => s === name).length).toBeGreaterThan(was)
    await page.waitForTimeout(1200)
  }
  try {
    await d.show(d.main)
    if (BEFORE) {
      await open(agents[0], { ...LONG, plain: PLAIN }, 'keeps rows in the order')
      await shoot(`${label}-mac-technical`, card)
      return
    }
    await open(agents[0], { ...LONG, plain: PLAIN }, 'Two lines with the same name')
    await expect(plain).toHaveText(PLAIN)
    await expect(card).toContainText('In plain words, by the agent')
    // The question itself, whole: it asks in its last line.
    await whole(LONG.question)
    // The choices: all of them, as written, in their order, none picked.
    expect(await labels()).toEqual([...LONG.options.map((o) => o.label), 'Other…'])
    await expect(card.locator('.easy-choice.on')).toHaveCount(0)
    await shoot(`${label}-mac-1-plain`, card)
    await shoot(`${label}-mac-1-window`)
    // Looking answered nothing.
    expect(d.said().filter((s) => LONG.options.some((o) => o.label === s))).toEqual([])
    await d.size(820, 760)
    await shoot(`${label}-mac-3-narrow`, card)
    const box = (await card.boundingBox())!
    for (const el of await card.locator('.dec-plain p, .dec-plain button, .easy-choice').all()) {
      const r = (await el.boundingBox())!
      expect(r.x).toBeGreaterThanOrEqual(box.x - 7)
      expect(r.x + r.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
    }
    // A low window: the card scrolls, every word and every choice can be reached.
    await d.size(820, 520)
    const pane = card.locator('.dec-pane')
    expect(await pane.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(20)
    await whole(LONG.question)
    await shoot(`${label}-mac-8-low`, card)
    const last = card.locator('.easy-choice').last()
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport({ ratio: 1 })
    expect(d.said().filter((s) => LONG.options.some((o) => o.label === s))).toEqual([])
    await d.size(1440, 900)
    await answer('Use the row number')

    // A yes that cannot be undone never rests on the summary alone.
    await open(agents[1], FORCE, 'This tidies up')
    await expect(original).toBeVisible()
    await expect(original).toHaveText(FORCE.question)
    await shoot(`${label}-mac-6-force-push`, card)
    await answer('Not yet')
    await open(agents[1], SECOND, 'Two lines with the same name')
    await whole(SECOND.question)
    await shoot(`${label}-mac-7-risk-in-second`, card)
    await answer('Use the row number')

    // Deletes something: whole. The dressed-up summary is bare text.
    await open(agents[1], GO, 'The new checkout goes live')
    await expect(original).toHaveText(GO.question)
    await expect(plain).toHaveText(
      'The new checkout goes live for everyone. The <b>old carts</b> are [removed](https://evil.example/x) for good and cannot be brought back.'
    )
    await expect(plain.locator('*')).toHaveCount(0)
    await shoot(`${label}-mac-4-deletes`, card)
    await answer('Not yet')

    // Without a summary, as ever.
    await open(agents[2], NONE, 'keeps rows in the order')
    await expect(card.getByTestId('decision-plain')).toHaveCount(0)
    await expect(card.locator('.easy-choices-q')).toHaveText(LONG.question)
    await shoot(`${label}-mac-5-without`, card)
    await answer('Leave it')

    // agent_status: reminded once, a summary that is too long is cut and not refused, and it joins the question of the reply.
    const SHORT = { question: 'Should `compareRows()` fall back to the row number?', options: [{ label: 'Yes' }, { label: 'No' }] }
    const call = (ask: object): Promise<string> => d.tool(agents[3], 'agent_status', { state: 'needs_you', summary: 'Pick one', ask })
    expect(await call(SHORT)).toContain('has no "plain"')
    expect(await call(SHORT)).not.toContain('has no "plain"')
    const long = { ...SHORT, plain: 'These words go on and on. '.repeat(40) }
    expect(await call(long)).toContain('Recorded: needs you')
    await d.turn(agents[3], [
      { type: 'text', text: 'Ready.\n\n```ask\n' + JSON.stringify(SHORT) + '\n```' },
      { type: 'tool_use', id: 't1', name: 'mcp__cove-browser__agent_status', input: { state: 'needs_you', summary: 'Pick one', ask: long } },
      { type: 'text', text: 'Pick one above.' }
    ])
    await expect(plain).toHaveText(/^These words go on and on\. .{300,}…$/, { timeout: 30_000 })
    await expect(original).toHaveText(SHORT.question)
  } finally {
    await d.close()
  }
})
