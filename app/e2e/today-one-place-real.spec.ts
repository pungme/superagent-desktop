import { test, expect, type Locator } from '@playwright/test'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { startDecisions, type DecisionApp } from './decisions-app'

/**
 * Today does not answer what a Conductor's one card answers (2026-12-30, "its always feel double that we ask 2
 * places"): it leads there. Other chats' requests are answered on Today with the reason, the command and the
 * pause; a saved login only on its own card. On a clone of real stores (COVE_PERF_DATA), made-up requests.
 * DECISIONS_SHOTS=<dir> takes pictures, light and dark; DECISIONS_PROJECT names the project. That a press in
 * the pause answers nothing is tested as a rule (lib/press-pause.test.ts); here, that the pause starts.
 */
const DATA = process.env.COVE_PERF_DATA
test.skip(!DATA, 'set COVE_PERF_DATA')

type Win = { __store: { getState(): { guardrailAsks: { preview: string }[]; setOverlay(o: string): void } } }

test('real data: Today leads to the one card, and answers other chats with the reason, the command and the pause', async () => {
  test.setTimeout(240_000)
  const d: DecisionApp = await startDecisions({ data: DATA!, shots: process.env.DECISIONS_SHOTS, project: process.env.DECISIONS_PROJECT })
  const { page, agents, tool, hook, shoot, sql } = d
  const [one] = agents
  // Chats of three other projects, none of them a Conductor's.
  const [a, b, c] = sql(
    `SELECT c.id FROM chats c JOIN workspaces w ON w.id = c.workspaceId
     WHERE w.kind = 'app' AND w.id != '__desktop_chat__' AND w.id != '${d.ws}' AND w.archivedAt IS NULL AND c.archivedAt IS NULL AND c.conductorParentId IS NULL
       AND c.claudeSessionId IS NOT NULL AND c.id NOT IN (SELECT conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL)
     GROUP BY w.id ORDER BY max(c.updatedAt) DESC LIMIT 3`
  ).split('\n')
  expect(c).toBeTruthy()
  const otherMain = sql(`SELECT conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL AND id != '${d.ws}' AND archivedAt IS NULL LIMIT 1`)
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
    await page.evaluate((x) => window.cove.conductorSend(x, 'go'), one)
    await page.evaluate((u) => window.cove.loginsSave({ name: 'Shop admin', origins: [u], username: 'qa@example.com', password: 'made-up-pw-5566', scope: 'global' }), siteUrl)
    expect(await tool(c, 'browser_navigate', { url: siteUrl })).toContain('Now at')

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

    await today()
    const rows = page.getByTestId('today-ask')
    const pointers = page.getByTestId('today-pointer')
    const agentRow = page.locator('[data-testid="today-agent"][data-state="needs-you"]', { hasText: '2 requests' })
    const row = (words: string): Locator => rows.filter({ hasText: words })
    await expect(agentRow).toHaveCount(1, { timeout: 30_000 })
    await expect(rows).toHaveCount(4)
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
    const guard = row('This turn read web, email or app content')
    await expect(guard).toHaveCount(1)
    await expect(guard.getByTestId('approval-command')).toContainText('rm -rf build/site')
    await expect(page.getByTestId('guard-why')).toHaveCount(1)
    // An ordinary one keeps it a click away; the login has only the way to its card.
    await expect(row('npm run build').getByTestId('approval-command')).toHaveCount(0)
    const login = row('Shop admin')
    await expect(login.getByRole('button')).toHaveText(['Open'])
    expect(await page.locator('.today').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    const box = page.locator('.today-asks')
    await d.size(1440, 1240)
    await expect(box).not.toHaveClass(/wait/)
    await shoot('19-today')
    await d.size(900, 1240)
    await expect(box).not.toHaveClass(/wait/)
    await shoot('20-today-narrow')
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
    await shoot('21-from-today')
    await deny()
    expect(await mains).toContain('deny')
    await today()
    await agentRow.click()
    await expect(card).toHaveAttribute('data-decision', 'permission', { timeout: 30_000 })
    // The one its row named, then the older one.
    await expect(card).toContainText('shorter-checkout')
    await deny()
    expect(await newer).toContain('deny')
    await expect(card).toContainText('npm test', { timeout: 15_000 })
    await deny()
    expect(await older).toContain('deny')
    await today()
    // Also when that Conductor has a question of its own open (this one's real store does).
    await pointers.filter({ hasText: 'git tag' }).click()
    await expect(card).toContainText('git tag', { timeout: 30_000 })
    await deny()
    expect(await theirs).toContain('deny')

    // The login: its own card, in its own chat.
    await today()
    await login.getByRole('button', { name: 'Open' }).click()
    const own = page.locator('[data-testid="login-ask"]:visible')
    await expect(own).toContainText('Shop admin', { timeout: 30_000 })
    await own.getByTestId('login-deny').click()
    expect(await signIn).toContain('said no')
  } catch (e) {
    console.log('FAILED', e) // the open calls end with the app and would be reported in its place
    throw e
  } finally {
    site.close()
    await d.close()
  }
})
