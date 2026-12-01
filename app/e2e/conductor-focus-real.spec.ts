import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: opening a Conductor puts the keyboard in its message box (conductor-focus.spec.ts is
 * the fixture version). COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite,
 * cloned again per run (`cp -c`), never written. FOCUS_SHOTS=<folder> keeps light/dark pictures.
 * FOCUS_A / FOCUS_B: the two projects (default superagent / wepush). One of B's agents is made to
 * run against a stand-in claude, as on a working day.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FOCUS_SHOTS
const A = process.env.FOCUS_A ?? 'superagent'
const B = process.env.FOCUS_B ?? 'wepush'

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

const inConductorBox = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null
    return !!a && a.matches('textarea.easy-input') && !!a.closest('[data-conductor-main]')
  })

/** Pixels between Main's view bottom and its transcript's end (ce72043a: must stay ~0). */
const gapFromEnd = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const s = [
      ...document.querySelectorAll<HTMLElement>('[data-conductor-main] .easy-scroll')
    ].find((e) => e.offsetParent !== null)
    return s ? Math.round(s.scrollHeight - s.clientHeight - s.scrollTop) : -1
  })

test('real data: a Conductor takes the keyboard when it opens', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-focusr-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-focusr-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    const rowOf = (n: string): ReturnType<Page['locator']> =>
      rows.filter({ hasText: n }).first().locator('.sidebar-conductor-name')
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shoot = async (name: string): Promise<void> => {
      if (OUT) await page.screenshot({ path: join(OUT, `${name}.png`) })
    }
    const box = page.locator('[data-conductor-main] textarea.easy-input').filter({ visible: true })
    const cards = page.getByTestId('conductor-session').filter({ visible: true })

    // A running agent in B.
    const running = await page.evaluate(async (b) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === b)
      if (!w) return null
      const st = await window.cove.conductorGet(w.id)
      const s = st?.sessions.find((x) => x.status !== 'closed' && x.state !== 'needs-you')
      if (!s) return null
      const r = await window.cove.conductorSend(s.chatId, 'Carry on, please.')
      return r.ok ? s.title : null
    }, B)
    console.log('RUNNING', running)

    const report: string[] = []
    // 1. A from the sidebar.
    await theme(false)
    await rowOf(A).click()
    await expect(cards.first()).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => inConductorBox(page), { timeout: 5_000 }).toBe(true)
    await page.keyboard.type('typed without clicking')
    await expect(box).toHaveValue(/typed without clicking$/)
    await page.waitForTimeout(1200)
    report.push(`${A}: focused, ${await cards.count()} agents, gap ${await gapFromEnd(page)}px`)
    await shoot(`1-${A}-light`)

    // 2. Switch to B (dark): its own box has the keyboard.
    await theme(true)
    await rowOf(B).click()
    await expect.poll(() => inConductorBox(page), { timeout: 5_000 }).toBe(true)
    await page.keyboard.type('and here too')
    await expect(box).toHaveValue(/and here too$/)
    await page.waitForTimeout(1500)
    report.push(`${B}: focused, ${await cards.count()} agents, gap ${await gapFromEnd(page)}px`)
    await shoot(`2-${B}-dark`)

    // 3. Open an agent, type in it, come back: the Conductor's box again.
    await cards.nth(1).locator('.cr-open').click()
    await expect(page.getByTestId('conductor-inspector')).toBeVisible()
    await page.locator('.workspace-view.docked textarea.easy-input').first().click()
    await expect.poll(() => inConductorBox(page)).toBe(false)
    await page.waitForTimeout(800)
    await shoot(`3-${B}-agent-open-dark`)
    await page.getByTestId('conductor-inspector-back').click()
    await expect.poll(() => inConductorBox(page), { timeout: 5_000 }).toBe(true)
    report.push(`back from agent: focused, gap ${await gapFromEnd(page)}px`)
    await theme(false)
    await page.waitForTimeout(800)
    await shoot(`4-${B}-back-light`)

    // 4. Back to A: the draft typed there is still there and the caret is at its end.
    await rowOf(A).click()
    await expect.poll(() => inConductorBox(page), { timeout: 5_000 }).toBe(true)
    await page.keyboard.type('!')
    await expect(box).toHaveValue(/typed without clicking!$/)
    report.push(`${A} again: focused, draft kept, gap ${await gapFromEnd(page)}px`)
    console.log('REPORT\n' + report.join('\n'))
    for (const line of report) expect(Number(line.match(/gap (-?\d+)px/)![1])).toBeLessThan(4)
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, fake]) rmSync(d, { recursive: true, force: true })
  }
})
