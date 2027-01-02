import { expect, test } from '@playwright/test'
import { startDecisions } from './decisions-app'

/** An ask block whose scope (or another field) is no text: the card and every chat draw it, and it is answered. */
const DATA = process.env.COVE_PERF_DATA
test.skip(!DATA, 'set COVE_PERF_DATA to a data copy')

test('an object scope is a line on the card, never the end of the conversation', async () => {
  test.setTimeout(240_000)
  const d = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, quiet: true })
  const { page, agents, main } = d
  const card = page.locator('[data-testid="conductor-escalations"]:visible')
  const scope = card.locator('.easy-choices-scope')
  const broken = page.locator('.error-boundary')
  const text = 'For: {"commit":"1a2b3c4","target":"the test site"}'
  try {
    await d.show(main)
    await d.ask(agents[0], { question: 'Which header goes on the test site?', scope: { target: 'the test site', commit: '1a2b3c4' }, options: [{ label: 'Short', hint: 'One line, more room below' }, { label: 'Tall', hint: 'With the picture' }] })
    await expect(scope).toHaveText(text, { timeout: 40_000 })
    await expect(broken).toHaveCount(0)
    await page.waitForTimeout(1200)
    await d.shoot('scope-object-window')
    await d.shoot('scope-object-card', card)
    // Kept as the agent wrote it, and read again from there: the card and the agent's own chat.
    expect(d.sql(`SELECT count(*) FROM chat_events WHERE chatId = '${agents[0]}' AND data LIKE '%\\"scope\\":{\\"target\\"%'`)).not.toBe('0')
    await page.reload()
    await d.show(main)
    await expect(scope).toHaveText(text, { timeout: 40_000 })
    await d.show(agents[0])
    // Its own chat names an open question in one line; the whole of it stands there once answered (below).
    await expect(page.getByText('Waiting for your decision').locator('visible=true').first()).toBeVisible({ timeout: 40_000 })
    await expect(broken).toHaveCount(0)
    await d.show(main)
    await expect(card.locator('.easy-choice').first()).toBeVisible()
    await page.waitForTimeout(1200)
    await card.locator('.easy-choice', { hasText: 'Short' }).click()
    await expect.poll(() => d.said().filter((s) => s === 'Short').length, { timeout: 20_000 }).toBe(1)
    await d.show(agents[0])
    await expect(page.locator('.easy-choices.settled .easy-choices-scope:visible').first()).toHaveText(text, { timeout: 40_000 })
    await expect(broken).toHaveCount(0)
    await d.show(main)
    // Every other field odd at once.
    await d.ask(agents[1], { question: { en: 'Which one?' }, scope: ['a', 1], next: { do: 'it' }, options: ['Plain words', { label: 7, hint: { why: 'low' } }, null] })
    await expect(card.locator('.easy-choices-q')).toHaveText('{"en":"Which one?"}', { timeout: 40_000 })
    await expect(card.locator('.easy-choice-label')).toHaveText(['Plain words', '7', 'Other…'])
    await expect(broken).toHaveCount(0)
  } finally {
    await d.close()
  }
})
