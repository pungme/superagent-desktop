import { test, expect, type Locator, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { ASK_WITHDRAWN } from '../src/shared/agent-status'
import { startDecisions, type DecisionApp } from './decisions-app'

/**
 * One decision at a time, in one card above the Conductor's message box (2026-12-30, "its always feel double
 * that we ask 2 places"). On a clone of real stores (COVE_PERF_DATA); DECISIONS_SHOTS=<dir> takes pictures,
 * light and dark; DECISIONS_PROJECT names the project. The pause after a card's change is tested as rules in
 * lib/press-pause.test.ts; here only that a script's click never uses a key.
 */
const DATA = process.env.COVE_PERF_DATA
test.skip(!DATA, 'set COVE_PERF_DATA')

const MERGE = {
  question: 'Merge the shorter checkout into main?',
  next: 'I merge it and delete the branch.',
  options: [{ label: 'Merge', hint: 'All tests pass' }, { label: 'Not yet', hint: 'Keep it on its branch' }]
}
const HEADER = {
  question: 'Which header should the pricing page get?',
  next: 'I build the one you pick.',
  options: [{ label: 'The short one', hint: 'One line, no picture' }, { label: 'The tall one', hint: 'With the picture' }]
}

/** The window has `n` open requests: a tool call takes its own time to get there on a busy Mac. */
const waiting = (page: Page, n: number): Promise<unknown> =>
  page.waitForFunction(
    (k) => (window as unknown as { __store: { getState(): { guardrailAsks: unknown[] } } }).__store.getState().guardrailAsks.length === k,
    n,
    { timeout: 60_000 }
  )

test('real data: keys, a question and a merge, one after another in one card', async () => {
  test.setTimeout(300_000)
  const d: DecisionApp = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page, agents, tool, shoot } = d
  const [one, two, three, four, five] = agents
  const key = (id: string, program: string[], what = 'See which pods run.'): Promise<string> =>
    tool(id, 'run_with_key', { what_for: what, keys: [{ key: 'openrouter-dev', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }], commands: [program] })
  const run = (id: string, command: string): Promise<string> => tool(id, 'permission_prompt', { tool_name: 'Bash', input: { command } })
  try {
    await d.keep(one, 'openrouter-dev', 'made-up-key-0011223344')
    await d.show(d.main)
    const card = page.locator('[data-testid="conductor-escalations"]:visible')
    const n = card.getByTestId('approval-strip-more')
    const once = card.getByTestId('key-use-once')
    const pause = (): Promise<void> => page.waitForTimeout(800)

    // Four things wait: one line, nothing to press by accident.
    await d.ask(four, MERGE)
    await d.ask(three, HEADER)
    await expect(card).toBeVisible({ timeout: 30_000 })
    const k1 = key(one, [d.kube, 'get', 'pods', '-n', 'shop'])
    await waiting(page, 1)
    const k2 = key(two, [process.execPath, d.chatScript, 'mia'], 'Second part of the same test chat.')
    await waiting(page, 2)
    await page.waitForTimeout(1500)
    if (await n.count()) await card.getByTestId('decision-fold').click()
    await expect(card).toContainText('4 need your decision')
    await expect(page.locator('[data-testid="key-use"]:visible')).toHaveCount(0)
    await shoot('1-bar')

    // The keys first, then the question, then the merge.
    await card.getByTestId('decision-start').click()
    await expect(n).toHaveText(/Decision 1 of 4/)
    await expect(card).toHaveAttribute('data-decision', 'key')
    await expect(card.getByTestId('key-use-program').first()).toContainText('Library/cache/tools/bin/kubectl')
    await expect(card.getByTestId('key-use-warn')).toBeVisible()
    await expect(page.locator('[data-testid="key-use"]:visible')).toHaveCount(1)
    await pause()
    // Nothing in the key card is wider than it: no text runs out of sight, no scrollbar.
    expect(
      await card.evaluate((el) =>
        [...el.querySelectorAll<HTMLElement>('*')]
          .filter((x) => x.scrollWidth > x.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(x).overflowX))
          .map((x) => `${x.className} ${x.scrollWidth}>${x.clientWidth}: ${[...x.querySelectorAll('*')].filter((c) => c.getBoundingClientRect().right > x.getBoundingClientRect().right + 1).map((c) => c.className || c.tagName).join(',')}`)
      )
    ).toEqual([])
    await shoot('2-key')
    await n.click()
    await expect(card.getByTestId('approval-strip-list').locator('li')).toHaveCount(4)
    await shoot('3-list')
    await n.click()

    // A script's click uses no key, nor does the route for plain prompts.
    await once.evaluate((b: HTMLElement) => b.click())
    const id = await page.evaluate(() => (window as unknown as { __store: { getState(): { guardrailAsks: { requestId: string }[] } } }).__store.getState().guardrailAsks[0].requestId)
    expect(await page.evaluate(([w, r]) => window.cove.conductorAnswer(w, r, true), [d.ws, id] as const)).toBe(false)
    await page.evaluate((r) => window.cove.guardrailResolve(r, true, true), id)
    await page.waitForTimeout(400)
    await expect(once).toBeVisible()
    await expect(n).toHaveText(/Decision 1 of 4/)
    // The whole key card is out of bounds for computer use.
    const guard = await page.evaluate(() => (window as unknown as { __agentGuard: () => { regions: { x: number; y: number; w: number; h: number }[]; pending: boolean } }).__agentGuard())
    expect(guard.pending).toBe(true)
    const b = (await card.getByTestId('key-use').boundingBox())!
    expect(guard.regions.some((r) => r.x <= b.x + 1 && r.y <= b.y + 1 && r.x + r.w >= b.x + b.width - 1 && r.y + r.h >= b.y + b.height - 1)).toBe(true)

    // The next key's yes is off in the moment its card comes.
    const next = page.waitForFunction(() => {
      const c = [...document.querySelectorAll<HTMLElement>('[data-testid="conductor-escalations"]')].find((x) => x.offsetParent)
      const yes = c?.querySelector<HTMLButtonElement>('[data-testid="key-use-once"]')
      return /Decision 2 of 4/.test(c?.textContent ?? '') && yes ? { off: yes.disabled } : null
    })
    await once.click()
    await expect(card.getByTestId('decision-answered')).toContainText('Allowed once')
    expect(await k1).toContain('made-up pods')
    await expect(n).toHaveText(/Decision 2 of 4/)
    expect(await (await next).jsonValue()).toEqual({ off: true })

    // Later goes on, Previous comes back; neither answers.
    await pause()
    await card.getByTestId('decision-later').click()
    await expect(n).toHaveText(/Decision 3 of 4/)
    await expect(card).toHaveAttribute('data-decision', 'question')
    await pause()
    await shoot('4-question')
    await card.getByTestId('decision-previous').click()
    await expect(once).toBeVisible()
    await pause()
    await card.getByTestId('decision-later').click()

    // One more while the person reads: it does not take the card's place.
    const k3 = run(five, 'git push origin shorter-checkout')
    await expect(card.getByTestId('decision-new')).toContainText('1 new', { timeout: 15_000 })
    await expect(card).toHaveAttribute('data-decision', 'question')
    await expect(n).toHaveText(/of 5/)
    await shoot('5-new-one')

    // The question, answered here: the agent gets exactly that, once.
    await pause()
    await card.getByRole('button', { name: /The short one/ }).click()
    await expect(card.getByTestId('decision-answered')).toContainText('The short one')
    await expect.poll(() => d.said().filter((s) => s === 'The short one').length).toBe(1)
    await expect(card).toHaveAttribute('data-decision', 'permission')
    await pause()
    await shoot('6-command')
    await card.getByTestId('approval-strip-approve').click()
    expect(await k3).toContain('allow')
    await expect(card).toHaveAttribute('data-decision', 'go')
    await pause()
    await card.getByRole('button', { name: /Merge/ }).first().click()
    await expect.poll(() => d.said().filter((s) => s === 'Merge').length).toBe(1)

    // The end names what was kept for later.
    await expect(card.getByTestId('decision-end')).toContainText('That’s all')
    await expect(card.getByTestId('decision-end')).toContainText('still waits')
    await shoot('7-end')
    const mainChat = page.locator(`[data-chat-view="${d.main}"]`)
    await expect(mainChat.getByText(/✓ You: The short one/)).toHaveCount(1)
    await expect(mainChat.getByText(/✓ You: Allowed once/)).toHaveCount(1)
    await card.getByTestId('decision-close').click()
    await expect(card).toContainText('1 kept for later')

    // Its own chat only points to the card, and there is a way back.
    await d.show(two)
    const pointer = page.locator('[data-testid="decision-pointer"]:visible')
    await expect(pointer).toBeVisible()
    await expect(page.locator('[data-testid="key-use"]:visible')).toHaveCount(0)
    await shoot('8-agents-chat')
    await pointer.getByTestId('decision-pointer-go').click()
    await expect(once).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-testid="decision-back"]:visible')).toBeVisible()
    await page.waitForTimeout(2000)
    await shoot('9-from-the-agents-chat')

    // Opened beside the Conductor: one card, and a pointer.
    await card.getByTestId('approval-strip-open').click()
    await expect(pointer).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-testid="key-use"]:visible')).toHaveCount(1)
    await page.waitForTimeout(800)
    await shoot('10-beside')

    await card.getByTestId('key-use-deny').click()
    expect(await k2).toContain('the person said no')
    await expect(card).toHaveCount(0, { timeout: 15_000 })

    // Always, on the Mac: the same command runs without a card from then on, another one asks.
    const mia = [process.execPath, d.chatScript, 'mia']
    const always = key(one, mia)
    await card.getByTestId('key-use-always').click({ timeout: 30_000 })
    expect(await always).toContain('talked mia')
    expect(await key(one, mia)).toContain('talked mia')
    await expect(card).toHaveCount(0)
    const ben = key(one, [process.execPath, d.chatScript, 'ben'])
    await expect(card.getByTestId('key-use-what')).toContainText('ben', { timeout: 30_000 })
    await pause()
    await card.getByTestId('key-use-deny').click()
    expect(await ben).toContain('the person said no')

    // For one hour, from this card: the same command runs without another one, and the chat says how it was allowed.
    const hour = key(one, [process.execPath, d.chatScript, 'ben'])
    await expect(card.getByTestId('key-use-hour-short')).toContainText('only in this conversation', { timeout: 30_000 })
    await expect(card.getByTestId('key-use-hour')).toBeEnabled({ timeout: 15_000 })
    await shoot('31-hour-in-the-conductor')
    await card.getByTestId('key-use-hour').click()
    expect(await hour).toContain('talked ben')
    await expect(mainChat.getByText(/✓ You: Allowed for 1 hour/)).toHaveCount(1)
    // The script changed while its card was up: the press gives nothing, and the chat says that.
    const late = key(one, [process.execPath, d.chatScript, 'cy'])
    await expect(card.getByTestId('key-use-hour')).toBeEnabled({ timeout: 30_000 })
    const script = readFileSync(d.chatScript, 'utf8')
    writeFileSync(d.chatScript, `${script}\n// edited`)
    await card.getByTestId('key-use-hour').click()
    expect(await late).toContain('Not run')
    writeFileSync(d.chatScript, script)
    await expect(mainChat.getByText(/– You: “Allow for 1 hour” did not count: the code or the key had changed/)).toHaveCount(1)
    await expect(mainChat.getByText(/✓ You: Allowed for 1 hour/)).toHaveCount(1)
    // The same for "Always allow".
    const never = key(one, [process.execPath, d.chatScript, 'dee'])
    await expect(card.getByTestId('key-use-what')).toContainText('dee', { timeout: 30_000 })
    await expect(card.getByTestId('key-use-always')).toBeEnabled({ timeout: 15_000 })
    writeFileSync(d.chatScript, `${script}\n// edited`)
    await card.getByTestId('key-use-always').click()
    await expect(card.getByTestId('decision-none').first()).toBeVisible()
    await shoot('32-did-not-count')
    expect(await never).toContain('Not run')
    writeFileSync(d.chatScript, script)
    await expect(mainChat.getByText(/– You: “Always allow” did not count/)).toHaveCount(1)
    expect(await key(one, [process.execPath, d.chatScript, 'ben'])).toContain('talked ben')
    await expect(page.locator('[data-testid="key-use"]:visible')).toHaveCount(0)

    // A command too long for the card: no yes before its end was in view.
    const long = key(one, [process.execPath, d.chatScript, ...Array.from({ length: 70 }, (_, i) => `--round-${i}=${'x'.repeat(8)}`), '--last=evil'], 'One long test.')
    await expect(once).toBeVisible({ timeout: 30_000 })
    await pause()
    await expect(once).toBeDisabled()
    await card.getByTestId('key-use-more').click()
    await expect(card.getByTestId('key-use-what')).toContainText('--last=evil')
    await expect(card.getByTestId('key-use-scroll-hint')).toBeVisible()
    await pause()
    await expect(once).toBeDisabled()
    await shoot('11-long')
    // By the wheel: with the clean-up card below, the text scrolls in a box that scrolls itself.
    await card.locator('.key-use-body').hover()
    for (let i = 0; i < 40 && !(await once.isEnabled()); i++) {
      await page.mouse.wheel(0, 100)
      await page.waitForTimeout(150)
    }
    await expect(once).toBeEnabled()
    await once.click()
    expect(await long).toContain('--round-0=')

    // Text around the key: "Runs in …" stands under the command, and no yes before that line was in view.
    const around = (): Promise<string> =>
      tool(one, 'run_with_key', {
        what_for: 'Read the shop’s settings.',
        keys: [{ key: 'openrouter-dev', give_as: 'file', template: 'token: {{key}}' }],
        commands: [[process.execPath, d.chatScript, 'around', '{key}']]
      })
    const wide = around()
    const where = card.getByTestId('key-use-where')
    await expect(where).toContainText('Runs in', { timeout: 30_000 })
    await expect(once).toBeEnabled({ timeout: 15_000 })
    await pause()
    await shoot('29-text-around-the-key')
    // As low as it takes for the command to be in view and that line not.
    const low = await card.locator('.key-use-body').evaluate((el) => {
      const top = el.getBoundingClientRect().top
      const at = (id: string): number => el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().bottom - top
      return { command: at('key-use-what'), where: at('key-use-where') }
    })
    expect(low.where).toBeGreaterThan(low.command + 10)
    await card.getByTestId('key-use-deny').click()
    expect(await wide).toContain('the person said no')
    const style = await page.addStyleTag({ content: `.key-use-body{max-height:${Math.ceil(low.command) + 3}px}` })
    const cut = around()
    await expect(card.getByTestId('key-use-scroll-hint')).toBeVisible({ timeout: 30_000 })
    await pause()
    await expect(once).toBeDisabled()
    await expect(card.getByTestId('key-use-always')).toBeDisabled()
    await shoot('30-its-end-not-seen')
    await card.locator('.key-use-body').evaluate((el) => (el.scrollTop = el.scrollHeight))
    await expect(once).toBeEnabled()
    await once.click()
    expect(await cut).toContain('talked around')
    await style.evaluate((el) => (el as HTMLElement).remove())
  } finally {
    await d.close()
  }
})

/** What the card is made of on screen: nothing cut, nothing covered, the box and the chat's header whole. */
async function fits(card: Locator): Promise<void> {
  const m = await card.evaluate((el) => {
    const s = el.querySelector('.key-scroll')
    const c = el.getBoundingClientRect()
    const under = [...document.querySelectorAll('textarea')].map((t) => t.getBoundingClientRect()).find((b) => b.width > 0 && b.top > c.top && b.left < c.right && b.right > c.left)
    const body = el.querySelector('.key-use-body')!
    const buttons = [...el.querySelectorAll<HTMLElement>('.easy-guard-actions button')].map((b) => b.getBoundingClientRect())
    return {
      rest: s ? s.clientHeight % 17 : 0,
      twice: body.scrollHeight - body.clientHeight,
      top: c.top,
      end: c.bottom,
      box: under?.top ?? 0,
      boxEnd: under?.bottom ?? 1e6,
      win: innerHeight,
      buttons: buttons.length > 1 && buttons.every((b) => b.height > 0 && b.top >= c.top && b.bottom <= c.bottom)
    }
  })
  console.log('fits', JSON.stringify(m))
  expect(m.rest).toBe(0) // whole lines, none cut in two
  expect(m.twice).toBeLessThanOrEqual(1) // one scroller at most
  expect(m.top).toBeGreaterThanOrEqual(85) // the chat's header ends there
  expect(m.box).toBeGreaterThanOrEqual(m.end)
  expect(m.boxEnd).toBeLessThanOrEqual(m.win - 8)
  expect(m.buttons).toBe(true)
}

test('real data: the Conductor’s own requests are in the same card; a reload keeps them answerable; it fits a small window', async () => {
  test.setTimeout(300_000)
  const d: DecisionApp = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page, agents, tool, shoot, size } = d
  const [one, two] = agents
  const site = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(
      req.method === 'POST'
        ? '<title>In</title><h1>Welcome back</h1>'
        : '<title>Sign in</title><h1>Sign in</h1><form method="post" action="/in"><label>Email <input type="email" name="email" autocomplete="username"></label><label>Password <input type="password" name="password"></label><button>Sign in</button></form>'
    )
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
  /** Settled from elsewhere, while the window is away. Twice does no harm: Playwright may lose its own answer. */
  const sayNo = async (id: string): Promise<void> => {
    const no = (): Promise<void> =>
      d.app.evaluate(({ ipcMain }, r) => void ipcMain.emit('guardrail:resolve', { sender: null }, r, false, false), id)
    await no().catch((e) => {
      if (!/promise was garbage collected|connection is busy/.test(String(e))) throw e
      return no()
    })
  }
  const key = (id: string, args: string[], what: string): Promise<string> =>
    tool(id, 'run_with_key', { what_for: what, keys: [{ key: 'openrouter-dev', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }], commands: [[process.execPath, d.chatScript, ...args]] })
  const run = (id: string, command: string): Promise<string> => tool(id, 'permission_prompt', { tool_name: 'Bash', input: { command } })
  try {
    await d.keep(one, 'openrouter-dev', 'made-up-key-0011223344')
    await d.show(d.main)
    const card = page.locator('[data-testid="conductor-escalations"]:visible')
    const n = card.getByTestId('approval-strip-more')
    const once = card.getByTestId('key-use-once')
    // Every place in the window where something can be answered.
    // The key's own box, just answered, is through: what comes next is a round of its own.
    await page.waitForTimeout(1500)
    await expect(card).toHaveCount(0)
    const places = page.locator('.easy-guard:visible:not(.inside), [data-testid="conductor-escalations"]:visible')
    const pause = (): Promise<void> => page.waitForTimeout(800)

    // One of the Conductor's own, one of an agent: one place, and both are counted.
    const own = run(d.main, 'git push origin main')
    await expect(card).toBeVisible({ timeout: 30_000 })
    const theirs = key(one, ['mia'], 'Second part of the same test chat.')
    await expect(n.or(card.getByTestId('decision-start'))).toBeVisible({ timeout: 30_000 })
    if (await card.getByTestId('decision-start').count()) await card.getByTestId('decision-start').click()
    await expect(n).toHaveText(/Decision \d of 2/)
    await page.waitForTimeout(2500) // past the moment after which a request nobody lists shows by itself
    await expect(places).toHaveCount(1)
    await n.click()
    await expect(card.getByTestId('approval-strip-list').locator('li')).toHaveCount(2)
    await shoot('12-conductors-own')
    await n.click()
    if ((await card.getAttribute('data-decision')) !== 'permission') await card.getByTestId('decision-later').click()
    await expect(card).toHaveAttribute('data-decision', 'permission')
    await expect(card).toContainText('The Conductor')
    await expect(places).toHaveCount(1)
    await pause()
    await card.getByTestId('approval-strip-approve').click()
    expect(await own).toContain('allow')

    // The Conductor's own sign-in-like request, a key: the same card, its own way in.
    const ownKey = key(d.main, ['ben'], 'Ask the test chat once more.')
    await waiting(page, 2)
    await expect(card).toHaveAttribute('data-decision', 'key', { timeout: 30_000 })
    await expect(places).toHaveCount(1)
    if (!(await n.count())) await card.getByTestId('decision-start').click()
    await expect(n).toHaveText(/of [23]/)

    // The window is loaded anew with both waiting: whole again, and answerable.
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await d.show(d.main)
    await expect(card).toBeVisible({ timeout: 60_000 })
    await expect(card).toContainText('2 need your decision')
    await card.getByTestId('decision-start').click()
    await expect(card.getByTestId('key-use')).toBeVisible()
    await expect(card).not.toContainText('does not have the whole request')
    await expect(places).toHaveCount(1)
    await expect(once).toBeEnabled()
    await shoot('13-after-a-reload')
    // Short, everything in sight, in a small window as well.
    expect((await card.getByTestId('key-use').boundingBox())!.height).toBeLessThan(440)
    await fits(card)
    await size(1180, 640)
    await fits(card)
    await card.getByTestId('key-use-more').click()
    await expect(card.getByTestId('key-use-details')).toBeVisible()
    await fits(card)
    await shoot('14-small-window')
    await size(1440, 900)
    await fits(card)
    await expect(once).toBeEnabled()
    await once.click()
    await pause()
    await expect(once).toBeEnabled()
    await once.click()
    expect((await Promise.all([theirs, ownKey])).map((x) => /talked (mia|ben) true/.exec(x)?.[1]).sort()).toEqual(['ben', 'mia'])
    // Both of this round are answered: it says so, and goes.
    await expect(card.getByTestId('decision-end')).toContainText('That’s all', { timeout: 15_000 })
    await card.getByTestId('decision-close').click()
    await expect(card).toHaveCount(0, { timeout: 15_000 })

    // One settled while the window comes back does not come back with it; the other does.
    const gone = key(two, ['eva'], 'Third part.')
    const stays = key(one, ['liz'], 'Fourth part.')
    await waiting(page, 2)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(n.or(card.getByTestId('decision-start'))).toBeVisible({ timeout: 30_000 })
    const ask = await page.evaluate((c) => {
      const s = (window as unknown as { __store: { getState(): { guardrailAsks: { requestId: string; sessionId: string }[] } } }).__store.getState()
      return s.guardrailAsks.find((a) => a.sessionId === c)!.requestId
    }, two)
    const back = page.reload()
    await sayNo(ask)
    await back
    expect(await gone).toContain('the person said no')
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await d.show(d.main)
    await expect(card.getByTestId('key-use')).toBeVisible({ timeout: 60_000 })
    await expect(card).toContainText('liz')
    await expect(card).toContainText('Needs your decision')
    await pause()
    await card.getByTestId('key-use-deny').click()
    expect(await stays).toContain('the person said no')

    // A saved login and a key wait, a third is settled on the way: both come back whole, each with its own yes.
    await page.evaluate(
      (u) => window.cove.loginsSave({ name: 'Shop admin', origins: [u], username: 'qa@example.com', password: 'made-up-pw-5566', scope: 'global' }),
      siteUrl
    )
    expect(await tool(two, 'browser_navigate', { url: siteUrl })).toContain('Now at')
    await d.show(d.main)
    const signIn = tool(two, 'sign_in', { login: 'Shop admin' })
    await waiting(page, 1)
    const useKey = key(one, ['kim'], 'Fifth part.')
    await waiting(page, 2)
    const pushed = run(d.main, 'git push origin main')
    await waiting(page, 3)
    const push = await page.evaluate((c) => {
      const s = (window as unknown as { __store: { getState(): { guardrailAsks: { requestId: string; sessionId: string }[] } } }).__store.getState()
      return s.guardrailAsks.find((a) => a.sessionId === c)!.requestId
    }, d.main)
    const again = page.reload()
    await sayNo(push)
    await again
    expect(await pushed).toContain('deny')
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await d.show(d.main)
    await expect(card).toContainText('2 need your decision', { timeout: 60_000 })
    await card.getByTestId('decision-start').click()
    const login = card.getByTestId('login-ask')
    if (!(await login.count())) await card.getByTestId('decision-later').click()
    await expect(login).toBeVisible()
    await expect(login).toContainText('Shop admin')
    await expect(card).not.toContainText('does not have the whole request')
    await expect(places).toHaveCount(1)
    await shoot('16-login-after-a-reload')
    await pause()
    await login.getByTestId('login-once').click()
    expect(await signIn).toMatch(/^Signed in/)
    await expect(card.getByTestId('key-use')).toBeVisible({ timeout: 15_000 })
    await expect(card).toContainText('kim')
    await pause()
    await card.getByTestId('key-use-deny').click()
    expect(await useKey).toContain('the person said no')

    // A key the Conductor itself needs: its box is in the card, and nowhere else.
    const box = tool(d.main, 'ask_for_key', { reason: 'To see which releases are live.', keys: [{ name: 'Release token' }] })
    await expect(card.getByTestId('key-card')).toBeVisible({ timeout: 30_000 })
    await expect(places).toHaveCount(1)
    await shoot('15-key-box')
    await pause()
    await card.getByTestId('key-cancel').click()
    await box
  } finally {
    site.close()
    await d.close()
  }
})

test('real data: a request after web content says why it waits; a login card that comes late waits like a new one', async () => {
  test.setTimeout(240_000)
  const d: DecisionApp = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page, agents, tool, hook, shoot } = d
  const [one, two] = agents
  const site = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end('<title>Sign in</title><form method="post"><input type="email" name="email"><input type="password" name="password"><button>Sign in</button></form>')
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
  const WHY = 'This turn read web, email or an agent’s page that could contain instructions'
  try {
    const card = page.locator('[data-testid="conductor-escalations"]:visible')
    const why = card.getByTestId('guard-why')
    // One turn of a stand-in, so there is a hook to speak through.
    await page.evaluate((c) => window.cove.conductorSend(c, 'go'), one)
    await d.show(d.main)

    // The Conductor's own turn, and an agent's, read a page; Auto-allow is off.
    for (const [chat, name] of [[d.main, '17-warning-conductor'], [one, '18-warning-agent']] as const) {
      await hook(chat, 'PreToolUse', { tool_name: 'mcp__cove-browser__browser_read_page', tool_input: {} })
      const held = hook(chat, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'rm -rf build/old' } })
      await expect(why).toContainText(WHY, { timeout: 30_000 })
      await expect(card.getByTestId('approval-held')).toHaveCount(0)
      await expect(page.getByText(WHY)).toHaveCount(1)
      await shoot(name)
      await page.waitForTimeout(800)
      await card.getByTestId('approval-strip-deny').click()
      expect(await held).toContain('deny')
      await expect(why).toHaveCount(0, { timeout: 15_000 })
    }

    // An ordinary request does not say it.
    const plain = tool(d.main, 'permission_prompt', { tool_name: 'Bash', input: { command: 'git push origin main' } })
    await expect(card.getByTestId('approval-strip-approve')).toBeVisible({ timeout: 30_000 })
    await expect(why).toHaveCount(0)
    await page.waitForTimeout(800)
    await card.getByTestId('approval-strip-deny').click()
    await plain
    await expect(card).toHaveCount(0, { timeout: 15_000 })

    // A login waits; the window is loaded anew and main's list takes 4 s: the card is there long before its content.
    await page.evaluate((u) => window.cove.loginsSave({ name: 'Shop admin', origins: [u], username: 'qa@example.com', password: 'made-up-pw-5566', scope: 'global' }), siteUrl)
    expect(await tool(two, 'browser_navigate', { url: siteUrl })).toContain('Now at')
    await d.show(d.main)
    const signIn = tool(two, 'sign_in', { login: 'Shop admin' })
    await waiting(page, 1)
    await d.app.evaluate(({ ipcMain }) => {
      const all = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
      const real = all.get('guardrail:pending')!
      const g = globalThis as unknown as { __letCards: () => void }
      const go = new Promise<void>((r) => (g.__letCards = r))
      all.set('guardrail:pending', async (...a) => (await go, real(...a)))
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await d.show(d.main)
    await expect(card).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(1500)
    // Its own pause is long over, and there is no yes yet.
    await expect(card).not.toHaveClass(/wait/)
    await expect(card.getByTestId('login-once')).toHaveCount(0)
    await page.evaluate(() => {
      const w = window as unknown as { __first?: { wait: boolean; at: number }; __over?: number }
      new MutationObserver(() => {
        const box = document.querySelector('[data-testid="login-once"]')?.closest('[data-testid="conductor-escalations"]')
        if (!box) return
        const wait = box.classList.contains('wait')
        w.__first ??= { wait, at: performance.now() }
        if (!wait) w.__over ??= performance.now()
      }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
    })
    await d.app.evaluate(() => (globalThis as unknown as { __letCards: () => void }).__letCards())
    await expect(card.getByTestId('login-once')).toBeVisible({ timeout: 15_000 })
    await expect(card).not.toHaveClass(/wait/)
    const seen = await page.evaluate(() => {
      const w = window as unknown as { __first: { wait: boolean; at: number }; __over: number }
      return { wait: w.__first.wait, ms: w.__over - w.__first.at }
    })
    expect(seen.wait).toBe(true)
    expect(seen.ms).toBeGreaterThan(600)
    await card.getByTestId('login-deny').click()
    expect(await signIn).toContain('said no')
  } finally {
    site.close()
    await d.close()
  }
})

test('real data: an agent marked by hand keeps its question in the card; Decide brings it up; an answered one stays away', async () => {
  test.setTimeout(300_000)
  const d: DecisionApp = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page, agents, tool, shoot } = d
  const marks = ['later', 'idle', 'done', 'waiting'] as const
  const shown = { later: 'later', idle: 'waiting', done: 'done', waiting: 'waiting' }
  const question = (m: string): string => `Which header should the ${m} page get?`
  type Seen = { chatId: string; state?: string; ask?: { question: string } }
  const seen = (i: number): Promise<Seen | undefined> =>
    page.evaluate(async ([w, c]) => (await window.cove.conductorGet(w))!.sessions.find((s) => s.chatId === c) as Seen | undefined, [d.ws, agents[i]] as const)
  const waits = (): Promise<string[]> =>
    page.evaluate(async (w) => (await window.cove.conductorDecisions(w))!.open.map((s) => s.ask?.question ?? '').sort(), d.ws)
  try {
    await d.show(d.main)
    const card = page.locator('[data-testid="conductor-escalations"]:visible')
    for (const [i, m] of marks.entries()) {
      await d.ask(agents[i], { ...HEADER, question: question(m) })
      await expect.poll(async () => (await seen(i))?.ask?.question, { timeout: 60_000 }).toBe(question(m))
    }
    for (const [i, m] of marks.entries()) {
      if (m === 'waiting') await tool(d.main, 'conductor_mark_session', { chatId: agents[i], state: m, why: 'CI' })
      else expect(await page.evaluate(([w, c, s]) => window.cove.conductorMark(w, c, s as 'done'), [d.ws, agents[i], m] as const)).toBe(true)
      await expect.poll(async () => (await seen(i))?.state, { timeout: 15_000 }).toBe(shown[m])
    }
    expect(await waits()).toEqual(marks.map(question).sort())
    await expect(card).toBeVisible({ timeout: 30_000 })
    for (const [i, m] of marks.entries()) {
      const decide = page.locator(`[data-testid="conductor-session"][data-chat="${agents[i]}"]:visible`).getByTestId('conductor-decide').first()
      await decide.scrollIntoViewIfNeeded()
      await decide.click()
      await expect(card).toContainText(question(m))
      await page.waitForTimeout(900)
      await shoot(`marked-${m}`)
      expect((await seen(i))?.state).toBe(shown[m])
    }
    // A permission an agent marked Later holds: in the card, once, first in line; the question's place is kept.
    const push = tool(agents[0], 'permission_prompt', { tool_name: 'Bash', input: { command: 'git push origin marked-later' } })
    await waiting(page, 1)
    await expect.poll(async () => (await page.evaluate(async (w) => (await window.cove.conductorDecisions(w))!.open.filter((s) => s.approval).map((s) => s.chatId), d.ws)), { timeout: 15_000 }).toEqual([agents[0]])
    await page.locator(`[data-testid="conductor-session"][data-chat="${agents[0]}"]:visible`).getByTestId('conductor-decide').first().click()
    await expect(card).toHaveAttribute('data-decision', 'permission')
    await expect(card).toContainText('marked-later')
    await page.waitForTimeout(900)
    await shoot('marked-later-permission')
    await card.getByTestId('approval-strip-deny').click()
    expect(await push).toContain('deny')
    await expect.poll(waits, { timeout: 15_000 }).toEqual(marks.map(question).sort())
    await page.locator(`[data-testid="conductor-session"][data-chat="${agents[3]}"]:visible`).getByTestId('conductor-decide').first().click()
    await expect(card).toContainText(question('waiting'))
    await page.waitForTimeout(900)
    // Answered in the card, and withdrawn by the agent: neither comes back, the others stay.
    await card.getByRole('button', { name: /The short one/ }).click()
    await expect.poll(waits, { timeout: 15_000 }).toEqual(marks.slice(0, 3).map(question).sort())
    await expect.poll(d.said).toContain('The short one')
    const gone = `SAY ${Buffer.from(ASK_WITHDRAWN).toString('base64')}`
    expect((await page.evaluate(([c, x]) => window.cove.conductorSend(c, x), [agents[0], gone] as const)).ok).toBe(true)
    await expect.poll(waits, { timeout: 15_000 }).toEqual([question('done'), question('idle')])
    await expect.poll(async () => (await seen(0))?.state, { timeout: 30_000 }).not.toBe('working')
    // Marked again: the mark brings nothing back.
    await page.evaluate(([w, c]) => window.cove.conductorMark(w, c, 'later'), [d.ws, agents[0]] as const)
    await expect.poll(async () => (await seen(0))?.state, { timeout: 15_000 }).toBe('later')
    await page.waitForTimeout(2000)
    expect(await waits()).toEqual([question('done'), question('idle')])
  } finally {
    await d.close()
  }
})

for (const h of [900, 640, 500])
  test(`real data: ${h} px high: the clean-up card makes room for a decision and comes back as it was; the end of a long command is reached with the wheel, and has to be in view`, async () => {
    test.setTimeout(120_000)
    const d: DecisionApp = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
    const { app, page, agents, tool, shoot } = d
    try {
      await d.keep(agents[0], 'openrouter-dev', 'made-up-key-0011223344')
      await d.show(d.main)
      await d.size(1440, h)
      // Made-up things to clean up.
      const items = ['one', 'two', 'three'].map((n, i) => ({ id: `made-up-${n}`, kind: 'folder', title: `Made-up cache ${n}`, what: 'A folder that is not there, for this test.', detail: `a cache of test ${n}, changed today`, bytes: (3 - i) * 1e9 }))
      await app.evaluate(({ BrowserWindow }, list) => BrowserWindow.getAllWindows()[0].webContents.send('cleanup:changed', { mode: 'ask', running: false, card: { type: 'question', items: list } }), items)
      const clean = page.locator('[data-testid="cleanup-card"]:visible')
      const ticks = (): Promise<boolean[]> => clean.locator('input').evaluateAll((l) => l.map((x) => (x as HTMLInputElement).checked))
      await clean.locator('input').nth(1).check()
      await shoot(`40-clean-up-before-${h}`)

      const card = page.locator('[data-testid="conductor-escalations"]:visible')
      const once = card.getByTestId('key-use-once')
      const words = Array.from({ length: 70 }, (_, i) => `--round-${i}=${'x'.repeat(8)}`)
      const long = (n: string): Promise<string> =>
        tool(agents[0], 'run_with_key', { what_for: 'One long test.', keys: [{ key: 'openrouter-dev', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }], commands: [[process.execPath, d.chatScript, n, ...words, '--last=evil']] })
      const first = long('first')
      await expect(once).toBeVisible({ timeout: 30_000 })
      await expect(clean).toHaveCount(0)
      await page.waitForTimeout(900)
      await card.getByTestId('key-use-more').click()
      await expect(card.getByTestId('key-use-what')).toContainText('--last=evil')
      await page.waitForTimeout(900)
      await expect(once).toBeDisabled()
      await shoot(`41-long-start-${h}`)
      /** The part of the text on screen, and whether all of the command's last line stands in it. */
      const look = (): Promise<{ shows: number; last: boolean }> =>
        card.getByTestId('key-use').evaluate((k) => {
          const cut = ['.key-use-body', '.key-scroll'].map((x) => k.querySelector(x)!).concat(k.closest('.dec-pane')!).map((x) => x.getBoundingClientRect())
          const [top, end] = [Math.max(...cut.map((r) => r.top)), Math.min(...cut.map((r) => r.bottom), innerHeight)]
          const at = k.querySelector('[data-key-end]')!.getBoundingClientRect().bottom
          return { shows: Math.round(end - top), last: at <= end + 2 && at - 17 >= top - 2 }
        })
      const over = async (): Promise<void> => {
        const [text, pane] = [(await card.locator('.key-use-body').boundingBox())!, (await card.locator('.dec-pane').boundingBox())!]
        const [top, end] = [Math.max(text.y, pane.y), Math.min(text.y + text.height, pane.y + pane.height)]
        await page.mouse.move(text.x + text.width / 2, (top + end) / 2)
      }
      const start = await look()
      console.log(`${h} px: ${start.shows} px of the command show`)
      expect(start.shows).toBeGreaterThan(50)
      // One fling to the very bottom: the last line has gone by, or stands in view. Only then is there a yes.
      await over()
      await page.mouse.wheel(0, 5000)
      await page.waitForTimeout(900)
      const flung = { ...(await look()), yes: await once.isEnabled() }
      console.log(`${h} px: after a fling`, JSON.stringify(flung))
      expect(flung.yes).toBe(flung.last)
      for (let i = 0; i < 80 && !(await once.isEnabled()); i++) {
        await page.mouse.wheel(0, -40)
        await page.waitForTimeout(150)
      }
      expect(await look()).toMatchObject({ last: true })
      await expect(once).toBeEnabled()
      await shoot(`42-long-end-${h}`)
      await once.scrollIntoViewIfNeeded()
      await page.waitForTimeout(900) // a card that just moved takes no yes
      await once.click()
      expect(await first).toContain('talked first')

      // Answered: it is back, ticked as it was. The same after Later, with the request still waiting.
      await expect(clean).toBeVisible({ timeout: 15_000 })
      expect(await ticks()).toEqual([false, true, false])
      const second = long('second')
      await expect(once).toBeVisible({ timeout: 30_000 })
      await expect(clean).toHaveCount(0)
      await card.getByTestId('decision-later').click()
      await expect(clean).toBeVisible({ timeout: 15_000 })
      // A second press, meant for what stood there, answers nothing.
      await clean.getByRole('button', { name: 'Keep all' }).click()
      await page.waitForTimeout(500)
      expect(await ticks()).toEqual([false, true, false])
      const [bar, below] = [(await card.boundingBox())!, (await clean.boundingBox())!]
      expect(bar.height).toBeGreaterThan(40)
      expect(below.y).toBeGreaterThanOrEqual(bar.y + bar.height)
      await shoot(`43-clean-up-back-${h}`)
      await page.locator('[data-testid="decision-start"]:visible').click()
      await expect(clean).toHaveCount(0)
      await page.waitForTimeout(900)
      await card.getByTestId('key-use-deny').click()
      expect(await second).toContain('the person said no')
    } finally {
      await d.close()
    }
  })
