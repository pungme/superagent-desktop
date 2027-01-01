import { test, expect, type Locator } from '@playwright/test'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { startDecisions, type DecisionApp } from './decisions-app'
import { pressAsk } from './stand-in'

/**
 * Today does not answer what a Conductor's one card answers (2026-12-30, "its always feel double that we ask 2
 * places"): it leads there. Other chats' requests are answered on Today with the reason, the command and the
 * pause; a saved login only on its own card. On a clone of real stores (COVE_PERF_DATA), made-up requests.
 * DECISIONS_SHOTS=<dir> takes pictures, light and dark; DECISIONS_PROJECT names the project. That a press in
 * the pause answers nothing is tested as a rule (lib/press-pause.test.ts); here, that the pause starts.
 */
const DATA = process.env.COVE_PERF_DATA
test.skip(!DATA, 'set COVE_PERF_DATA')

type Win = { __store: { getState(): { guardrailAsks: { preview: string }[]; setOverlay(o: string): void; tree: { workspaces: { id: string }[] }[] } } }

test('real data: Today leads to the one card, and answers other chats with the reason, the command and the pause', async () => {
  test.setTimeout(300_000)
  const d: DecisionApp = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page, agents, tool, hook, shoot, sql } = d
  const [one, two] = agents
  // Chats of five other projects, none of them a Conductor's.
  const [a, b, c, old, put] = sql(
    `SELECT c.id FROM chats c JOIN workspaces w ON w.id = c.workspaceId
     WHERE w.kind = 'app' AND w.id != '__desktop_chat__' AND w.id != '${d.ws}' AND w.archivedAt IS NULL AND c.archivedAt IS NULL AND c.conductorParentId IS NULL
       AND c.claudeSessionId IS NOT NULL AND c.id NOT IN (SELECT conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL)
     GROUP BY w.id ORDER BY max(c.updatedAt) DESC LIMIT 5`
  ).split('\n')
  expect(put).toBeTruthy()
  const otherMain = sql(`SELECT w.conductorChatId FROM workspaces w WHERE w.conductorChatId IS NOT NULL AND w.id != '${d.ws}' AND w.archivedAt IS NULL
     ORDER BY COALESCE(w.spaceId, 'default') != (SELECT COALESCE(spaceId, 'default') FROM workspaces WHERE id = '${d.ws}'),
       (SELECT count(*) FROM chats c WHERE c.conductorParentId = w.conductorChatId AND c.conductorClosedAt IS NULL) LIMIT 1`)
  expect(otherMain).toBeTruthy()
  const site = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end('<title>Sign in</title><form method="post"><input type="email" name="email"><input type="password" name="password"><button>Sign in</button></form>')
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
  const run = (id: string, command: string): Promise<string> => tool(id, 'permission_prompt', { tool_name: 'Bash', input: { command } })
  const until = (n: number): Promise<void> =>
    expect.poll(() => page.evaluate(() => (window as unknown as Win).__store.getState().guardrailAsks.length), { timeout: 60_000 }).toBe(n)
  const today = async (): Promise<void> => {
    await page.evaluate(() => (window as unknown as Win).__store.getState().setOverlay('today'))
    await expect(page.locator('.today h1')).toHaveText('Today')
  }
  try {
    // One turn of a stand-in, so there is a hook to speak through.
    await page.evaluate(() => window.cove.todayAsk('go'))
    // An agent with a question of its own; a permission comes on top of it below.
    await d.ask(two, { question: 'Which header should the pricing page get?', options: [{ label: 'The short one' }, { label: 'The tall one' }] })
    // Until every stand-in turn that follows from it is over: the end of a turn drops what its chat asked.
    let calm = 0
    await expect
      .poll(
        async () => {
          const busy = await page.evaluate(() =>
            Object.values((window as unknown as { __store: { getState(): { busy: Record<string, { generating?: boolean }> } } }).__store.getState().busy).some((x) => x.generating)
          )
          return (calm = busy ? 0 : calm + 1)
        },
        { timeout: 60_000, intervals: [500] }
      )
      .toBeGreaterThan(8)
    await page.evaluate((u) => window.cove.loginsSave({ name: 'Shop admin', origins: [u], username: 'qa@example.com', password: 'made-up-pw-5566', scope: 'global' }), siteUrl)
    for (const x of [c, old]) expect(await tool(x, 'browser_navigate', { url: siteUrl })).toContain('Now at')
    await page.evaluate((x) => window.cove.chatArchive([x], true), old)
    const putIn = sql(`SELECT workspaceId FROM chats WHERE id = '${put}'`)
    expect(await page.evaluate((w) => window.cove.projectArchive(w, true), putIn)).toMatchObject({ ok: true })

    const first = run(a, 'npm run build')
    await until(1)
    const second = run(a, 'npm run check')
    await until(2)
    await hook(b, 'PreToolUse', { tool_name: 'mcp__cove-browser__browser_read_page', tool_input: {} })
    const held = hook(b, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'cp -R build/site build/old\nrm -rf build/site\nnpm run site -- --clean' } })
    held.catch(() => undefined)
    await until(3)
    const signIn = tool(c, 'sign_in', { login: 'Shop admin' })
    await until(4)
    const mains = run(d.main, 'git push origin main')
    await until(5)
    const older = run(one, 'npm test')
    await until(6)
    const newer = run(one, 'git push origin shorter-checkout')
    await until(7)
    const theirs = run(otherMain, 'git tag v1.2.0')
    await until(8)
    const lint = run(two, 'npm run lint')
    await until(9)
    const oldSignIn = tool(old, 'sign_in', { login: 'Shop admin' })
    await until(10)
    const putAway = run(put, 'npm run release:notes')
    await until(11)

    await today()
    const rows = page.getByTestId('today-ask')
    const pointers = page.getByTestId('today-pointer')
    const agentRow = page.locator('[data-testid="today-agent"][data-state="needs-you"]', { hasText: '2 requests' })
    const row = (words: string): Locator => rows.filter({ hasText: words })
    await expect(agentRow).toHaveCount(1, { timeout: 30_000 })
    await expect(rows).toHaveCount(6)
    await expect(pointers).toHaveCount(2)

    // A Conductor's own and its agent's: a way to the card, nothing to answer.
    for (const p of [pointers.first(), pointers.last(), agentRow]) {
      await expect(p).toContainText('Decide')
      await expect(p.getByRole('button')).toHaveCount(0)
      expect(await p.textContent()).not.toMatch(/Allow|Deny/)
    }
    // Each says whose project it is, with its icon.
    for (const p of [...(await rows.all()), ...(await pointers.all()), agentRow]) {
      await expect(p.locator('.today-proj .project-tile')).toHaveCount(1)
      await expect(p.locator('.today-proj-name')).not.toHaveText(/^(Deleted project|)$/)
    }
    // The held one says why, and shows what it would run.
    const guard = row('This turn read web, email or an agent’s page')
    await expect(guard).toHaveCount(1)
    await expect(guard.getByTestId('approval-command')).toContainText('rm -rf build/site')
    await expect(page.getByTestId('guard-why')).toHaveCount(1)
    // An ordinary one keeps it a click away; the login has only the way to its card.
    await expect(row('npm run build').getByTestId('approval-command')).toHaveCount(0)
    const title = (id: string): string => sql(`SELECT title FROM chats WHERE id = '${id}'`)
    const login = row('Shop admin').filter({ hasText: title(c) })
    const oldLogin = row('Shop admin').filter({ hasText: title(old) })
    for (const l of [login, oldLogin]) await expect(l.getByRole('button')).toHaveText(['Open'])
    // The permission is what Decide opens, so the row names it and not the agent's question.
    const twoRow = page.locator('[data-testid="today-agent"]', { hasText: 'npm run lint' })
    await expect(twoRow).not.toContainText('Which header')
    // Each project's chip counts its rows below, the Conductor's own request with its agents'.
    const counts = (): Promise<{ chips: Record<string, number>; rows: Record<string, number> }> =>
      page.evaluate(() => {
        const chips: Record<string, number> = {}
        const rows: Record<string, number> = {}
        for (const c of document.querySelectorAll('[data-testid="today-conductors"] button')) {
          const n = /(\d+) needs? you/.exec(c.textContent ?? '')
          if (n) chips[c.textContent!.slice(0, n.index)] = Number(n[1])
        }
        for (const r of document.querySelectorAll('[data-testid="today-pointer"], [data-testid="today-agent"][data-state="needs-you"]')) {
          const name = r.querySelector('.today-proj-name')!.textContent!
          rows[name] = (rows[name] ?? 0) + 1
        }
        return { chips, rows }
      })
    const { chips, rows: below } = await counts()
    // The chips are the open workspace's Conductors; Needs you lists every workspace's.
    const here = new Set(
      sql(`SELECT name FROM workspaces WHERE COALESCE(spaceId, 'default') = (SELECT value FROM kv WHERE key = 'space.active')`).split('\n')
    )
    const listed = Object.fromEntries(Object.entries(below).filter(([name]) => here.has(name)))
    expect(chips).toEqual(listed)
    expect(Object.keys(below).length).toBeGreaterThan(1)
    // Two chips wherever the other Conductor is in this workspace too.
    if (here.has(sql(`SELECT name FROM workspaces WHERE conductorChatId = '${otherMain}'`))) expect(Object.keys(chips).length).toBeGreaterThan(1)
    expect(Math.max(...Object.values(chips))).toBeGreaterThanOrEqual(3)
    expect(await page.locator('.today').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    const box = page.locator('.today-asks')
    await d.size(1440, 1240)
    await expect(box).not.toHaveClass(/wait/)
    await shoot('22-today')
    await d.size(900, 1240)
    await expect(box).not.toHaveClass(/wait/)
    await shoot('23-today-narrow')
    await d.size(1440, 900)
    await expect(box).not.toHaveClass(/wait/)

    // A command that opens moves the rows under it: the pause starts. So it does when a row goes.
    const waited = (): Promise<{ wait: boolean }> =>
      page.evaluate(
        () =>
          new Promise((done) => {
            const el = document.querySelector('.today-asks')!
            const n = el.children.length + el.querySelectorAll('.apx-cmd').length * 100
            const o = new MutationObserver(() => {
              if (el.children.length + el.querySelectorAll('.apx-cmd').length * 100 === n) return
              o.disconnect()
              // The end of the frame in which it moved.
              requestAnimationFrame(() => setTimeout(() => done({ wait: el.classList.contains('wait') })))
            })
            o.observe(el, { childList: true, subtree: true })
          })
      )
    // So does the page's head when it takes another line, outside the part that scrolls.
    const head = await page.evaluate(async () => {
      const h = document.querySelector<HTMLElement>('.today-head')!
      h.style.paddingBottom = '60px'
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
      const wait = document.querySelector('.today-asks')!.classList.contains('wait')
      h.style.paddingBottom = ''
      return wait
    })
    expect(head).toBe(true)
    // Scrolling moves nothing in the list.
    await expect(box).not.toHaveClass(/wait/)
    const scrolled = await page.evaluate(async () => {
      document.querySelector('.today-scroll')!.scrollTop = 40
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)))
      return document.querySelector('.today-asks')!.classList.contains('wait')
    })
    expect(scrolled).toBe(false)
    let seen = waited()
    await row('npm run build').getByTestId('today-show-command').click()
    expect(await seen).toEqual({ wait: true })
    await expect(row('npm run build').getByTestId('approval-command')).toHaveText('npm run build')
    await expect(box).not.toHaveClass(/wait/)
    seen = waited()
    await row('npm run build').getByRole('button', { name: 'Allow' }).click()
    expect(await seen).toEqual({ wait: true })
    expect(await first).toContain('allow')
    await expect(box).not.toHaveClass(/wait/)
    await row('npm run check').getByRole('button', { name: 'Allow' }).click()
    expect(await second).toContain('allow')
    await expect(box).not.toHaveClass(/wait/)
    await guard.getByRole('button', { name: 'Deny' }).click()
    expect(await held).toContain('deny')

    // To the card: the Conductor's own request, then the agent's, then another project's.
    const card = page.locator('[data-testid="conductor-escalations"]:visible')
    const deny = async (): Promise<void> => {
      await expect(card).not.toHaveClass(/wait/)
      await card.getByTestId('approval-strip-deny').click()
    }
    await pointers.filter({ hasText: 'git push origin main' }).click()
    await expect(page.locator('.today')).toHaveCount(0)
    await expect(card).toContainText('git push origin main', { timeout: 30_000 })
    await expect(card).toContainText('The Conductor')
    await expect(card).not.toHaveClass(/wait/)
    await deny()
    expect(await mains).toContain('deny')
    await today()
    // Another agent's card is up in that Conductor; then the first one's newest is answered elsewhere.
    await twoRow.click()
    await expect(card).toContainText('npm run lint', { timeout: 30_000 })
    await today()
    await expect(agentRow).toContainText('shorter-checkout', { timeout: 15_000 })
    const oneRow = page.locator('[data-testid="today-agent"]', { hasText: title(one).replace(/^#?[\w-]*\d+:? /, '') })
    const id = await page.evaluate(() =>
      (window as unknown as { __store: { getState(): { guardrailAsks: { requestId: string; preview: string }[] } } }).__store.getState().guardrailAsks.find((x) => x.preview.includes('shorter-checkout'))!.requestId
    )
    // Past the window's own store: it hears of it as of an answer given anywhere else.
    await page.evaluate((r) => window.cove.guardrailResolve(r, false, false), id)
    expect(await newer).toContain('deny')
    // Its row names what is left at once, well before the agents are read again.
    await expect(oneRow).toContainText('npm test', { timeout: 400 })
    await expect(oneRow).not.toContainText('shorter-checkout')
    await shoot('24-answered-elsewhere')
    await oneRow.click()
    await expect(card).toContainText('npm test', { timeout: 30_000 })
    await expect(card).not.toContainText('npm run lint')
    await expect(card).not.toHaveClass(/wait/)
    await shoot('25-its-own-next')
    await deny()
    expect(await older).toContain('deny')
    await expect(card).toContainText('npm run lint', { timeout: 15_000 })
    await deny()
    expect(await lint).toContain('deny')
    await today()
    await pointers.filter({ hasText: 'git tag' }).click()
    await expect(card).toContainText('git tag', { timeout: 30_000 })
    await deny()
    expect(await theirs).toContain('deny')

    // The login: its own card, in its own chat.
    await today()
    await login.getByRole('button', { name: 'Open' }).click()
    const own = page.locator('[data-testid="login-ask"]:visible')
    await expect(own).toContainText('Shop admin', { timeout: 30_000 })
    await pressAsk(own.getByTestId('login-deny'))
    expect(await signIn).toContain('said no')
    // And one of an archived chat, which no list shows.
    await today()
    await oldLogin.getByRole('button', { name: 'Open' }).click()
    await expect(own).toContainText('Shop admin', { timeout: 30_000 })
    // The simulators are the Mac's real ones: this test shows none.
    await expect(page.getByText('Waiting for the first frame')).toHaveCount(0)
    await shoot('26-archived-login')
    await pressAsk(own.getByTestId('login-deny'))
    expect(await oldSignIn).toContain('said no')
    // And one whose whole project is archived.
    await today()
    await row('release:notes').getByRole('button', { name: 'Open' }).click()
    const guardCard = page.locator('.easy-guard:visible')
    await expect(guardCard).toContainText('release:notes', { timeout: 30_000 })
    // It is back among the projects: before, it only looked right when its chats happened to be loaded.
    expect(sql(`SELECT archivedAt IS NULL FROM workspaces WHERE id = '${putIn}'`)).toBe('1')
    expect(await page.evaluate((w) => (window as unknown as Win).__store.getState().tree.some((g) => g.workspaces.some((x) => x.id === w)), putIn)).toBe(true)
    await pressAsk(guardCard.getByTestId('guard-deny'))
    expect(await putAway).toContain('deny')
  } catch (e) {
    console.log('FAILED', e) // the open calls end with the app and would be reported in its place
    throw e
  } finally {
    site.close()
    await d.close()
  }
})
