import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, copyFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: the message box's buttons show their name and key on hover (lib/key-tip.ts).
 * COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite, cloned per run (`cp -c`).
 * KEYTIP_SHOTS=<folder> keeps the pictures. KEYTIP_PROJECT: the Conductor used (default wepush).
 * Covers the Conductor's box, an agent opened in it while it runs, a plain chat while it runs, light
 * and dark, and a narrow window; every tip must be inside the window and off its button.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.KEYTIP_SHOTS
const PROJECT = process.env.KEYTIP_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-k', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

function quietEntry(): string {
  const out = join(__dirname, '..', 'out')
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

type Seen = { text: string; inside: boolean; overlaps: boolean; side: string }

/** Hovers the button, waits past the delay, reads the tip and checks where it is. */
async function hoverTip(page: Page, button: Locator): Promise<Seen> {
  await page.mouse.move(5, 5)
  await expect(page.locator('.keytip')).toHaveCount(0)
  await button.hover()
  // Not before the delay…
  await page.waitForTimeout(250)
  expect(await page.locator('.keytip').count()).toBe(0)
  // …then shown.
  await expect(page.locator('.keytip')).toHaveCount(1, { timeout: 2_000 })
  await page.waitForTimeout(200) // its fade
  const b = (await button.boundingBox())!
  return page.evaluate((b) => {
    const t = document.querySelector('.keytip') as HTMLElement
    const r = t.getBoundingClientRect()
    const inside = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
    const overlaps = !(
      r.right <= b.x ||
      r.left >= b.x + b.width ||
      r.bottom <= b.y ||
      r.top >= b.y + b.height
    )
    return {
      text: t.innerText.replace(/\s+/g, ' ').trim(),
      inside,
      overlaps,
      side: t.dataset.side ?? ''
    }
  }, b)
}

test('real data: composer buttons show their name and key on hover', async () => {
  test.setTimeout(400_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-keytip-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-keytip-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: [quietEntry()],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const report: string[] = []
  const check = (where: string, s: Seen, expectText: RegExp): void => {
    report.push(`${where}: "${s.text}" ${s.side} inside=${s.inside} overlaps=${s.overlaps}`)
    expect(s.text, where).toMatch(expectText)
    expect(s.inside, `${where} inside the window`).toBe(true)
    expect(s.overlaps, `${where} off its button`).toBe(false)
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
        [w, h]
      )
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shoot = async (name: string, clipTo?: Locator): Promise<void> => {
      if (!OUT) return
      await page.screenshot({ path: join(OUT, `${name}.png`) })
      if (clipTo) {
        // A close-up: the button, its tip and the box around them.
        const b = (await clipTo.boundingBox())!
        const t = (await page.locator('.keytip').boundingBox())!
        const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
        const x = Math.max(0, Math.min(b.x, t.x) - 160)
        const y = Math.max(0, Math.min(b.y, t.y) - 40)
        const r = Math.min(vp.w, Math.max(b.x + b.width, t.x + t.width) + 40)
        const btm = Math.min(vp.h, Math.max(b.y + b.height, t.y + t.height) + 30)
        await page.screenshot({
          path: join(OUT, `${name}-close.png`),
          clip: { x, y, width: r - x, height: btm - y }
        })
      }
    }

    // An agent of the project, made to run from its own box below.
    const running = await page.evaluate(async (p) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === p)
      if (!w) return null
      const st = await window.cove.conductorGet(w.id)
      const s = st?.sessions.find((x) => x.status !== 'closed' && x.state !== 'needs-you')
      if (!s) return null
      return { title: s.title, chatId: s.chatId }
    }, PROJECT)
    report.push(`running agent: ${running?.title ?? 'none'}`)

    // 1. The Conductor's box.
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const main = page.locator('[data-conductor-main]').filter({ visible: true }).first()
    const mainBox = main.locator('textarea.easy-input')
    await expect(mainBox).toBeVisible({ timeout: 30_000 })
    await mainBox.fill('A draft to send')
    for (const dark of [false, true]) {
      await theme(dark)
      const tag = dark ? 'dark' : 'light'
      const attach = main.locator('button.easy-attach:not(.easy-save-later)')
      check(`conductor attach ${tag}`, await hoverTip(page, attach), /^Attach a file or image$/)
      await shoot(`conductor-attach-${tag}`, attach)
      const save = main.locator('button.easy-save-later')
      check(
        `conductor save ${tag}`,
        await hoverTip(page, save),
        /^Save for later ⌘S Set this aside/
      )
      await shoot(`conductor-save-${tag}`, save)
      const mic = main.locator('button.easy-mic')
      check(`conductor mic ${tag}`, await hoverTip(page, mic), /^Dictate ⌥Space Hold to talk/)
      await shoot(`conductor-mic-${tag}`, mic)
      const send = main.locator('button.easy-send')
      check(`conductor send ${tag}`, await hoverTip(page, send), /^Send ↩$/)
      await shoot(`conductor-send-${tag}`, send)
    }
    // A press hides it and it stays hidden while held (hold-to-dictate, hold-to-send).
    const send = main.locator('button.easy-send')
    await hoverTip(page, send)
    await page.mouse.down()
    await expect(page.locator('.keytip')).toHaveCount(0)
    await page.waitForTimeout(800)
    expect(await page.locator('.keytip').count()).toBe(0)
    await page.mouse.move(5, 5) // let go away from it: nothing is sent
    await page.mouse.up()
    await mainBox.fill('')

    // 2. The running agent opened beside the Conductor: Stop is ⌘. only (Esc means back there).
    if (running) {
      await page
        .getByTestId('conductor-session')
        .filter({ hasText: running.title })
        .first()
        .locator('.cr-open')
        .click()
      const docked = page
        .locator('[data-testid="agent-docked-chat"]')
        .filter({ visible: true })
        .first()
      const dockedBox = docked.locator('textarea.easy-input')
      await dockedBox.click()
      await dockedBox.fill('Carry on, please.')
      await dockedBox.press('Enter')
      const stop = docked.locator('button.easy-stop')
      await expect(stop).toBeVisible({ timeout: 30_000 })
      for (const dark of [true, false]) {
        await theme(dark)
        const tag = dark ? 'dark' : 'light'
        check(`agent stop ${tag}`, await hoverTip(page, stop), /^Stop ⌘\.$/)
        await shoot(`agent-stop-${tag}`, stop)
      }
    }

    // 3. A plain chat that runs: Stop is ⌘. or Esc; Send says what a click does mid-turn.
    await theme(false)
    // The same agent as a full chat (the real data has a Conductor in every project): there Esc stops.
    await page.getByRole('button', { name: 'Open big' }).first().click()
    await page.getByTestId('dock-big-full').click()
    await page.waitForTimeout(1500)
    // The plain chat's own box: on screen, not the Conductor's, not an opened agent's.
    await page.waitForFunction(
      () => {
        const box = [...document.querySelectorAll<HTMLTextAreaElement>('textarea.easy-input')].find(
          (e) =>
            e.offsetParent !== null &&
            !e.closest('[data-conductor-main], [data-testid="agent-docked-chat"]')
        )
        box?.setAttribute('data-e2e', 'plain-box')
        return !!box
      },
      null,
      { timeout: 30_000 }
    )
    const chatBox = page.locator('textarea[data-e2e="plain-box"]')
    await chatBox.click()
    const chatStop = page.locator('button.easy-stop').filter({ visible: true }).first()
    await expect(chatStop).toBeVisible({ timeout: 30_000 })
    for (const dark of [false, true]) {
      await theme(dark)
      const tag = dark ? 'dark' : 'light'
      check(`chat stop ${tag}`, await hoverTip(page, chatStop), /^Stop ⌘\. or Esc$/)
      await shoot(`chat-stop-${tag}`, chatStop)
    }
    await chatBox.fill('One more thing')
    const chatSend = page.locator('button.easy-send').filter({ visible: true }).first()
    check(
      'chat send while working',
      await hoverTip(page, chatSend),
      /^Send now ↩ Hold or right-click/
    )
    await shoot('chat-send-working-dark', chatSend)

    // 4. A narrow window: the tip at the right edge stays in.
    await size(720, 640)
    await page.waitForTimeout(800)
    for (const dark of [false, true]) {
      await theme(dark)
      const tag = dark ? 'dark' : 'light'
      check(`narrow send ${tag}`, await hoverTip(page, chatSend), /^Send now ↩/)
      await shoot(`narrow-send-${tag}`, chatSend)
      check(`narrow stop ${tag}`, await hoverTip(page, chatStop), /^Stop ⌘\. or Esc$/)
      await shoot(`narrow-stop-${tag}`, chatStop)
    }
    console.log('REPORT\n' + report.join('\n'))
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, fake]) rmSync(d, { recursive: true, force: true })
  }
})
