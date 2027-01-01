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
    'The `orders` table has 4.2M rows without an index on `customer_id`, so GET /api/v2/orders does a sequential scan (p95 3.8 s). Should I add it with `CREATE INDEX CONCURRENTLY` in migration 0147 (no write lock, about 12 min, leaves an INVALID index if it fails), or put a Redis cache with a 60 s TTL in src/server/orders/list.ts in front of the query?',
  next: 'I write migration 0147 or the cache, and run the order tests.',
  options: [
    { label: 'Add the index', hint: 'Migration 0147, CONCURRENTLY. Recommended.' },
    { label: 'Add the Redis cache', hint: '60 s TTL, one more service to run' },
    { label: 'Leave it', hint: 'p95 stays at 3.8 s' }
  ]
}
const PLAIN =
  'The order list is slow, and this decides how to make it fast. The first choice fixes the cause and customers notice nothing while it runs; I recommend it. The second is quicker to build, but new orders can show up a minute late.'
const GO = {
  question: 'Merge feat/checkout (3c763246) into main and delete the old `cart_v1` table?',
  options: [{ label: 'Merge and delete', hint: 'Recommended, all tests pass' }, { label: 'Not yet' }],
  // Dressed up: none of it may act.
  plain:
    'The new checkout goes live for everyone. The <b>old carts</b> are [removed](https://evil.example/x) for good and **cannot** be brought back.'
}
const NONE = { question: LONG.question, next: LONG.next, options: LONG.options }

test('real data: a technical question in plain words first', async () => {
  test.setTimeout(240_000)
  const d = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page, agents, shoot } = d
  const card = page.locator('[data-testid="conductor-escalations"]:visible')
  const plain = card.getByTestId('decision-plain-text')
  const details = card.getByTestId('decision-plain-details')
  const original = card.getByTestId('decision-original')
  const label = BEFORE ? 'before' : 'after'
  const labels = (): Promise<(string | null)[]> => card.locator('.easy-choice-label').allTextContents()
  const open = async (who: string, spec: object, says: string): Promise<void> => {
    await d.ask(who, spec)
    await expect(card).toContainText(says, { timeout: 30_000 })
    await page.waitForTimeout(1100)
  }
  const answer = async (name: string): Promise<void> => {
    await card.locator('.easy-choice', { hasText: name }).first().click()
    await expect.poll(() => d.said().filter((s) => s === name).length).toBeGreaterThan(0)
    await page.waitForTimeout(1200)
  }
  try {
    await d.show(d.main)
    if (BEFORE) {
      await open(agents[0], { ...LONG, plain: PLAIN }, 'sequential scan')
      await shoot(`${label}-mac-technical`, card)
      return
    }
    await open(agents[0], { ...LONG, plain: PLAIN }, 'The order list is slow')
    await expect(plain).toHaveText(PLAIN)
    await expect(card).toContainText('In plain words, by the agent')
    await expect(original).toHaveCount(0)
    await expect(details).toHaveAttribute('aria-expanded', 'false')
    // The choices: all of them, as written, in their order, none picked.
    expect(await labels()).toEqual([...LONG.options.map((o) => o.label), 'Other…'])
    await expect(card.locator('.easy-choice.on')).toHaveCount(0)
    await shoot(`${label}-mac-1-plain`, card)
    await shoot(`${label}-mac-1-window`)
    await details.click()
    await expect(original).toHaveText(LONG.question)
    await shoot(`${label}-mac-2-original`, card)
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
    await d.size(1440, 900)
    await answer('Add the index')

    // Deletes something: the original stands open from the start. The dressed-up summary is bare text.
    await open(agents[1], GO, 'The new checkout goes live')
    await expect(original).toHaveText(GO.question)
    await expect(plain).toHaveText(
      'The new checkout goes live for everyone. The <b>old carts</b> are [removed](https://evil.example/x) for good and cannot be brought back.'
    )
    await expect(plain.locator('*')).toHaveCount(0)
    await shoot(`${label}-mac-4-deletes`, card)
    await answer('Not yet')

    // Without a summary, as ever.
    await open(agents[2], NONE, 'sequential scan')
    await expect(card.getByTestId('decision-plain')).toHaveCount(0)
    await expect(card.locator('.easy-choices-q')).toHaveText(LONG.question)
    await shoot(`${label}-mac-5-without`, card)
    await answer('Leave it')

    // agent_status: reminded once, and its summary joins the question of the reply.
    const call = (ask: object): Promise<string> => d.tool(agents[3], 'agent_status', { state: 'needs_you', summary: 'Pick one', ask })
    expect(await call(NONE)).toContain('has no "plain"')
    expect(await call(NONE)).not.toContain('has no "plain"')
    await d.turn(agents[3], [
      { type: 'text', text: 'Ready.\n\n```ask\n' + JSON.stringify(NONE) + '\n```' },
      { type: 'tool_use', id: 't1', name: 'mcp__cove-browser__agent_status', input: { state: 'needs_you', summary: 'Pick one', ask: { ...NONE, plain: PLAIN } } },
      { type: 'text', text: 'Pick one above.' }
    ])
    await expect(plain).toHaveText(PLAIN, { timeout: 30_000 })
  } finally {
    await d.close()
  }
})
