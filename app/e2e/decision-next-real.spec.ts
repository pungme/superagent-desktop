import { test, expect, type Locator } from '@playwright/test'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { startDecisions } from './decisions-app'

/**
 * "Next" and "Close" on a decision that ended elsewhere, and "Deny" on one this window does not have whole, are the
 * card's own quiet buttons, not the browser's raw ones (2027-01-02, "something is broken"). Looks only: nothing is
 * pressed here; what they do is in decision-card.test.ts and shared/decisions.test.ts.
 * On a clone of real stores (COVE_PERF_DATA) with made-up requests; DECISIONS_SHOTS=<dir> takes pictures.
 */
const DATA = process.env.COVE_PERF_DATA
test.skip(!DATA, 'set COVE_PERF_DATA')

const LONG =
  'Please sign in to Google Play Console with the Google account that owns ChattyAI’s store listing, open Setup, then API access, and accept the new terms there. I cannot do this part: Google asks for a code on your phone. When the page says “Access granted”, press Done and I go on with the upload of the new build.'

interface Ask {
  requestId: string
  sessionId: string
}
type Store = { getState(): { guardrailAsks: Ask[] }; setState(x: object): void; subscribe(f: (s: { guardrailAsks: Ask[] }) => void): void }

/** What gives a button its look. */
const look = (b: Locator): Promise<Record<string, string>> =>
  b.evaluate((el) => {
    const s = getComputedStyle(el)
    const keys = ['borderTopStyle', 'borderTopWidth', 'borderTopColor', 'borderTopLeftRadius', 'paddingTop', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'color', 'backgroundColor', 'cursor'] as const
    return { ...Object.fromEntries(keys.map((k) => [k, s[k]])), height: `${el.getBoundingClientRect().height}` }
  })

/** The look of the card's other quiet buttons ("Deny" beside "Allow"), drawn where this one stands. */
const quiet = async (card: Locator): Promise<Record<string, string>> => {
  await card.evaluate((el) => {
    const span = Object.assign(document.createElement('span'), { className: 'perm-btns', innerHTML: '<button class="perm-deny" data-testid="probe">Deny</button>' })
    el.querySelector('.dec-pane')!.append(span)
  })
  const was = await look(card.getByTestId('probe'))
  await card.getByTestId('probe').evaluate((el) => el.parentElement!.remove())
  return was
}

/** On one line with the answer, clear of its words, and as far from the edge as the card's own text. */
const stands = async (card: Locator, at: string): Promise<void> => {
  const r = await card.evaluate((el) => {
    const box = (q: string): DOMRect => el.querySelector(q)!.getBoundingClientRect()
    const [c, b, time, head] = [el.getBoundingClientRect(), box('[data-testid="decision-next"]'), box('.dec-sent .dec-soft'), box('.dec-who')]
    return {
      right: Math.round(c.right - b.right),
      bottom: Math.round(c.bottom - b.bottom),
      above: Math.round(b.top - head.bottom),
      clear: b.left >= time.right,
      line: Math.abs(b.top + b.height / 2 - (time.top + time.height / 2)) <= 1,
      sideways: [...el.querySelectorAll('*')].some((x) => x.getBoundingClientRect().right > c.right)
    }
  })
  expect.soft(r, at).toEqual({ right: 13, bottom: 12, above: 10, clear: true, line: true, sideways: false })
}

async function open() {
  const d = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  await d.show(d.main)
  const card = d.page.locator('[data-testid="conductor-escalations"]:visible')
  const idOf = async (chat: string): Promise<string> => {
    await d.page.waitForFunction((c) => (window as unknown as { __store: Store }).__store.getState().guardrailAsks.some((a) => a.sessionId === c), chat, { timeout: 20_000 })
    return d.page.evaluate((c) => (window as unknown as { __store: Store }).__store.getState().guardrailAsks.find((a) => a.sessionId === c)!.requestId, chat)
  }
  /** What main tells the window when a phone answered. */
  const onPhone = (requestId: string): Promise<void> =>
    d.app.evaluate(
      ({ BrowserWindow }, r) => BrowserWindow.getAllWindows()[0].webContents.send('guardrail:resolved', { requestId: r, outcome: 'denied', by: 'ios' }),
      requestId
    )
  return { ...d, card, next: card.getByTestId('decision-next'), several: card.getByTestId('approval-strip-more'), idOf, onPhone }
}

test('real data: a long request with "Open", ended on the phone: Next, then Close', async () => {
  test.setTimeout(180_000)
  const d = await open()
  const { card, next } = d
  const [one, two] = d.agents
  try {
    void d.tool(one, 'browser_ask_user', { what: LONG })
    const r1 = await d.idOf(one)
    await expect(card).toContainText('Google Play Console', { timeout: 20_000 })
    void d.tool(two, 'browser_ask_user', { what: LONG })
    const r2 = await d.idOf(two)
    await expect(d.several).toHaveText(/Decision 1 of 2/, { timeout: 20_000 })
    await d.shoot('2-open', card)
    await d.onPhone(r1)
    await expect(next).toHaveText('Next', { timeout: 20_000 })
    await d.shoot('3-next-window')
    expect.soft(await look(next)).toEqual(await quiet(card))
    for (const [name, w] of [['wide', 1800], ['usual', 1440], ['narrow', 900]] as const) {
      await d.size(w, 900)
      await d.shoot(`3-next-${name}`, card)
      await stands(card, name)
    }
    await d.size(1440, 900)
    // With the focus on it, a ring to see.
    await next.evaluate((el: HTMLElement) => el.focus({ focusVisible: true } as FocusOptions))
    expect.soft(await next.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none')
    await d.shoot('4-next-focus', card)
    await next.evaluate((el: HTMLElement) => el.blur())

    // The other one is over as well: nothing to go on to.
    await d.onPhone(r2)
    await expect(next).toHaveText('Close', { timeout: 20_000 })
    expect.soft(await look(next)).toEqual(await quiet(card))
    await d.shoot('4-close', card)
  } finally {
    await d.close()
  }
})

test('real data: a command ended on the phone; one this window does not have whole', async () => {
  test.setTimeout(180_000)
  const site = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end('<title>Sign in</title><form method="post"><input type="email" name="email" autocomplete="username"><input type="password" name="password"><button>Sign in</button></form>')
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  const d = await open()
  const { page, card, next } = d
  const [one, two, three] = d.agents
  try {
    void d.tool(one, 'permission_prompt', { tool_name: 'Bash', input: { command: 'git push origin shorter-checkout' } })
    const r1 = await d.idOf(one)
    await expect(card.getByTestId('approval-strip-deny')).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(1200)
    await d.shoot('0-other-buttons', card)
    void d.tool(two, 'browser_ask_user', { what: LONG })
    await d.idOf(two)
    await expect(d.several).toHaveText(/Decision 1 of 2/, { timeout: 20_000 })
    await d.onPhone(r1)
    await expect(next).toHaveText('Next', { timeout: 20_000 })
    await d.shoot('1-next-command', card)
    expect.soft(await look(next)).toEqual(await quiet(card))
    await stands(card, 'a command')

    // Anew, with nothing open: a request whose card this window never got has one answer, "Deny".
    for (const c of [one, two]) {
      const id = c === one ? r1 : await d.idOf(two)
      await d.app.evaluate(({ ipcMain }, x) => void ipcMain.emit('guardrail:resolve', { sender: null }, x, false, false), id)
    }
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 20_000 })
    await d.show(d.main)
    await page.evaluate(() => {
      const s = (window as unknown as { __store: Store }).__store
      s.setState({ refreshGuardrailAsks: () => undefined, guardrailAsks: [], guardrailAsksKnown: true })
      s.subscribe((x) => x.guardrailAsks.length && s.setState({ guardrailAsks: [] }))
    })
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
    await page.evaluate(
      (u) => window.cove.loginsSave({ name: 'Shop admin', origins: [u], username: 'qa@example.com', password: 'made-up-pw-5566', scope: 'global' }),
      url
    )
    expect(await d.tool(three, 'browser_navigate', { url })).toContain('Now at')
    await d.show(d.main)
    void d.tool(three, 'sign_in', { login: 'Shop admin' })
    await expect(card).toContainText('does not have the whole request', { timeout: 20_000 })
    await page.waitForTimeout(1200)
    const deny = card.getByRole('button', { name: 'Deny', exact: true })
    await d.shoot('5-deny', card)
    expect.soft(await look(deny)).toEqual(await quiet(card))
    await d.size(900, 900)
    await d.shoot('5-deny-narrow', card)
  } finally {
    site.close()
    await d.close()
  }
})
