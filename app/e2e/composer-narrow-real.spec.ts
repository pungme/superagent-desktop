import { test, expect, _electron as electron, type Locator } from '@playwright/test'
import { join } from 'path'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  chmodSync,
  rmSync,
  copyFileSync,
  readFileSync,
  existsSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: the message box in a narrow pane ("make it looks better please", 2026-12-29: the
 * placeholder read one letter per line, with both scrollbars). The chat on screen is held to each
 * width, in the Conductor, an agent opened in it and a plain chat, in every state of the box.
 * COVE_PERF_DATA = copies of cove.db and transcripts.sqlite, cloned per run. NARROW_SHOTS=<folder>
 * keeps the pictures. NARROW_OUT = the build to launch (default out). NARROW_BEFORE=1 only measures.
 * NARROW_PROJECT: the Conductor used (default wepush). Agents are stand-ins that never answer.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.NARROW_SHOTS
const BUILD = process.env.NARROW_OUT ?? 'out'
const BEFORE = !!process.env.NARROW_BEFORE
const PROJECT = process.env.NARROW_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-n', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

const LONG =
  'Please look at the message box in the narrow pane again and check that the text wraps over the whole width.\nSecond line with a longer path /Users/someone/projects/superagent/app/src/renderer/src/components/EasyChat.tsx\nThird.'
const WIDTHS = [120, 160, 200, 240, 300, 360, 400, 420, 440]

test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: the message box in a narrow pane', async () => {
  test.setTimeout(900_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-narrow-fake-'))
  for (const n of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, n), FAKE)
    chmodSync(join(fake, n), 0o755)
  }
  const home = mkdtempSync(join(tmpdir(), 'cove-narrow-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-narrow-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const build = join(__dirname, '..', BUILD, 'main')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(build, 'quiet-launch.cjs'))
  const urlFile = join(fake, 'mcp-url.txt')
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PATH: `${fake}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home,
    COVE_E2E_QUIET: '1',
    COVE_USER_DATA: data,
    COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
    COVE_E2E_STRICT_MCP: '1',
    COVE_E2E_MCP_URL_FILE: urlFile,
    NODE_ENV: 'production'
  }
  delete env.COVE_E2E_RELAY
  const app = await electron.launch({
    args: [
      '--force-device-scale-factor=2',
      '--use-mock-keychain',
      '--password-store=basic',
      join(build, 'quiet-launch.cjs')
    ],
    env
  })
  const report: string[] = []
  const bad: string[] = []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      for (const k of ['cove.onboarded', 'cove.connectionsOffered', 'cove.e2e'])
        localStorage.setItem(k, '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })

    const theme = async (dark: boolean): Promise<void> => {
      await app.evaluate(({ nativeTheme }, x) => {
        nativeTheme.themeSource = x ? 'dark' : 'light'
      }, dark)
      await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' })
      await page.evaluate(
        (x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(200)
    }

    /** Holds the chat to a width (null = as laid out), measures the box and takes its picture. */
    const look = async (
      chat: Locator,
      where: string,
      state: string,
      widths = WIDTHS
    ): Promise<void> => {
      for (const w of [...widths, null]) {
        await chat.evaluate((el, w) => {
          const s = (el as HTMLElement).style
          s.width = w ? `${w}px` : ''
          s.maxWidth = w ? `${w}px` : ''
          s.minWidth = w ? `${w}px` : ''
          s.alignSelf = w ? 'flex-start' : ''
        }, w)
        await page.waitForTimeout(350)
        const m = await chat.evaluate((el) => {
          const row = el.querySelector<HTMLElement>('.easy-input-row')!
          const box = row.querySelector<HTMLTextAreaElement>('textarea.easy-input')!
          const c = el.getBoundingClientRect()
          const buttons = [...row.querySelectorAll<HTMLElement>('button')]
            .filter(
              (b) => b.offsetParent !== null && !b.closest('[role="menu"], .easy-mention-menu')
            )
            .map((b) => ({ n: b.className.split(' ')[0], r: b.getBoundingClientRect() }))
          const out = buttons
            .filter((b) => b.r.left < c.left - 0.5 || b.r.right > c.right + 0.5)
            .map((b) => b.n)
          const over: string[] = []
          buttons.forEach((a, i) =>
            buttons.slice(i + 1).forEach((b) => {
              if (
                a.r.left < b.r.right - 1 &&
                a.r.right > b.r.left + 1 &&
                a.r.top < b.r.bottom - 1 &&
                a.r.bottom > b.r.top + 1
              )
                over.push(`${a.n}/${b.n}`)
            })
          )
          const cs = getComputedStyle(box)
          return {
            chat: Math.round(c.width),
            textW: Math.round(
              box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
            ),
            textH: Math.round(box.getBoundingClientRect().height),
            rowH: Math.round(row.getBoundingClientRect().height),
            hScroll: box.scrollWidth > box.clientWidth + 1 || row.scrollWidth > row.clientWidth + 1,
            out: out.join(','),
            over: over.join(',')
          }
        })
        const tag = `${where}-${state}-${w ?? 'full'}`
        report.push(`${tag} ${JSON.stringify(m)}`)
        console.log(report.at(-1))
        const narrow = m.chat <= 420
        if (m.hScroll) bad.push(`${tag}: horizontal scroll`)
        if (narrow && m.out) bad.push(`${tag}: outside the chat ${m.out}`)
        if (narrow && m.over) bad.push(`${tag}: overlapping ${m.over}`)
        if (narrow && m.textW < m.chat - 70) bad.push(`${tag}: text only ${m.textW}px of ${m.chat}`)
        if (state.startsWith('empty') && m.textH > 40)
          bad.push(`${tag}: empty box ${m.textH}px high`)
        if (OUT && (w === null || [120, 200, 300, 400].includes(w)))
          for (const dark of [false, true]) {
            await theme(dark)
            const r = (await chat.boundingBox())!
            const h = Math.min(r.height, 330)
            await page.screenshot({
              path: join(OUT, `${tag}-${dark ? 'dark' : 'light'}.png`),
              clip: { x: r.x, y: r.y + r.height - h, width: r.width, height: h }
            })
          }
      }
      await chat.evaluate((el) => (el as HTMLElement).removeAttribute('style'))
    }

    const running = await page.evaluate(async (p) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === p)
      if (!w) return null
      const st = await window.cove.conductorGet(w.id)
      const s = st?.sessions.find((x) => x.status !== 'closed' && x.state !== 'needs-you')
      return { ws: w.id, title: s?.title ?? null }
    }, PROJECT)
    if (!running)
      console.log(
        'PROJECTS',
        JSON.stringify(
          await page.evaluate(async () =>
            (await window.cove.storeTree()).map((g) =>
              [g, g.workspaces.map((w) => w.name)].slice(1)
            )
          )
        )
      )
    expect(running, `project ${PROJECT}`).not.toBeNull()
    report.push(`running agent: ${running!.title}`)

    // 1. The Conductor.
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const main = page
      .locator('.easy-chat:has(textarea.easy-input)')
      .filter({ visible: true })
      .first()
    await expect(main.locator('textarea.easy-input')).toBeVisible({ timeout: 30_000 })
    await main.locator('textarea.easy-input').fill('')
    await look(main, 'conductor', 'empty', [300, 400])
    await main.locator('textarea.easy-input').fill(LONG)
    await look(main, 'conductor', 'long', [200, 400])
    await main.locator('textarea.easy-input').fill('')

    // 2. An agent opened in the Conductor, idle and then working.
    if (running!.title) {
      await page
        .getByTestId('conductor-session')
        .filter({ hasText: running!.title })
        .first()
        .locator('.cr-open')
        .click()
      const docked = page
        .locator('[data-testid="agent-docked-chat"] .easy-chat')
        .filter({ visible: true })
        .first()
      const box = docked.locator('textarea.easy-input')
      await expect(box).toBeVisible({ timeout: 30_000 })
      await box.fill('')
      await look(docked, 'agent', 'empty')
      await box.fill('Carry on, please.')
      await box.press('Enter')
      await expect(docked.locator('button.easy-stop')).toBeVisible({ timeout: 30_000 })
      await look(docked, 'agent', 'empty-working')
      await box.fill('One more thing')
      await look(docked, 'agent', 'short-working')
      await box.fill('')
    }

    // 3. A plain chat.
    const chatId = await page.evaluate((w) => window.cove.chatCreate(w), running!.ws)
    type S = {
      setActive(w: string): void
      selectChat(w: string, c: string): void
      arrangeSplit(t: { ws: string; chat: string }[], f: number, o: 'row' | 'col'): void
    }
    await expect
      .poll(
        async () => {
          await page.evaluate(
            ([w, c]) => {
              const s = (window as unknown as { __store: { getState(): S } }).__store.getState()
              s.setActive(w)
              s.selectChat(w, c)
            },
            [running!.ws, chatId] as const
          )
          await page.waitForTimeout(800)
          return page.evaluate(() => {
            const el = [...document.querySelectorAll<HTMLElement>('.easy-chat')].find(
              (e) =>
                e.offsetParent !== null &&
                !e.closest('[data-conductor-main], [data-testid="agent-docked-chat"]') &&
                e.querySelector('textarea.easy-input')
            )
            document
              .querySelectorAll('[data-e2e="plain"]')
              .forEach((e) => e.removeAttribute('data-e2e'))
            el?.setAttribute('data-e2e', 'plain')
            return !!el
          })
        },
        { timeout: 150_000 }
      )
      .toBe(true)
    const plain = page.locator('.easy-chat[data-e2e="plain"]')
    const box = plain.locator('textarea.easy-input')
    await expect(box).toBeEnabled({ timeout: 30_000 })
    await look(plain, 'chat', 'empty')
    await box.fill('Fix the header')
    await look(plain, 'chat', 'short')
    await box.fill(LONG)
    await look(plain, 'chat', 'long')
    await box.fill('')
    await box.evaluate((el) => {
      const c = document.createElement('canvas')
      c.width = 320
      c.height = 200
      const g = c.getContext('2d')!
      g.fillStyle = '#4a7bd0'
      g.fillRect(0, 0, 320, 200)
      const bytes = Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), (x) =>
        x.charCodeAt(0)
      )
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      )
    })
    await expect(plain.locator('.easy-attachment img')).toBeVisible({ timeout: 10_000 })
    await look(plain, 'chat', 'image')
    await plain.locator('.easy-attachment-remove').click()

    // A key card above the box.
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    const token = await app.evaluate(
      (_e, [w, c]) =>
        (globalThis as unknown as { __mcpToken: (w: string, c: string) => string }).__mcpToken(
          w,
          c
        ),
      [running!.ws, chatId] as const
    )
    await app.evaluate(
      (_e, [c, p]) =>
        (
          globalThis as unknown as { __loginTestCaller: (c: string, p: number) => void }
        ).__loginTestCaller(c as string, p as number),
      [chatId, process.pid] as const
    )
    void fetch(`${readFileSync(urlFile, 'utf8')}?ws=${running!.ws}&chat=${chatId}&k=${token}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'ask_for_key',
          arguments: { reason: 'To read the build logs.', keys: [{ name: 'CI token' }] }
        }
      })
    }).catch(() => undefined)
    const card = plain.locator('[data-testid="key-card"]')
    await expect(card).toBeVisible({ timeout: 20_000 })
    await look(plain, 'chat', 'empty-keycard', [200, 300])

    // Working, with @-mention pills in the text (their mirror must lie on the text).
    await box.fill('Carry on')
    await box.press('Enter')
    await expect(plain.locator('button.easy-stop')).toBeVisible({ timeout: 30_000 })
    await look(plain, 'chat', 'empty-working')
    await box.fill('One more thing')
    await look(plain, 'chat', 'short-working')
    await box.fill('')

    // @-mention pills: their mirror has to lie exactly on the text, narrow and wide.
    await box.pressSequentially('Look at @')
    const item = plain.locator('.easy-mention-item').first()
    if (await item.isVisible({ timeout: 10_000 }).catch(() => false)) {
      await item.click()
      await box.pressSequentially('and say what it does')
      for (const w of [200, 300, null]) {
        await plain.evaluate((el, w) => {
          const s = (el as HTMLElement).style
          s.width = s.maxWidth = s.minWidth = w ? `${w}px` : ''
        }, w)
        await page.waitForTimeout(400)
        const off = await plain.evaluate((el) => {
          const a = el.querySelector('textarea.easy-input')!.getBoundingClientRect()
          const m = el.querySelector('.easy-input-mirror')
          if (!m) return null
          const b = m.getBoundingClientRect()
          return [b.x - a.x, b.y - a.y, b.width - a.width, b.height - a.height].map(Math.round)
        })
        report.push(`pills-${w ?? 'full'} mirror off by ${JSON.stringify(off)}`)
        console.log(report.at(-1))
        if (off && off.some((v) => Math.abs(v) > 1))
          bad.push(`pills-${w ?? 'full'}: mirror off ${off}`)
        if (OUT)
          await plain
            .locator('.easy-input-row')
            .screenshot({ path: join(OUT, `pills-${w ?? 'full'}.png`) })
      }
      await plain.evaluate((el) => (el as HTMLElement).removeAttribute('style'))
    } else report.push('pills: no mention menu')
    await box.fill('')

    // 4. As the app lays it out: a split of two real chats in a small window.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1040, 700))
    const other = await page.evaluate((w) => window.cove.chatCreate(w), running!.ws)
    await page.waitForTimeout(1000)
    const tiles = page.locator('.easy-chat:has(textarea.easy-input)').filter({ visible: true })
    // Asked again until both are up: a chat still loading can take the split's focus away.
    await expect
      .poll(
        async () => {
          if ((await tiles.count()) !== 2)
            await page.evaluate(
              ([w, a, b]) =>
                (window as unknown as { __store: { getState(): S } }).__store
                  .getState()
                  .arrangeSplit(
                    [
                      { ws: w, chat: a },
                      { ws: w, chat: b }
                    ],
                    1,
                    'row'
                  ),
              [running!.ws, chatId, other] as const
            )
          await page.waitForTimeout(3000)
          return tiles.count()
        },
        { timeout: 150_000 }
      )
      .toBe(2)
    await page.waitForTimeout(1500)
    for (let i = 0; i < 2; i++) {
      const w = await tiles.nth(i).evaluate((e) => Math.round(e.getBoundingClientRect().width))
      const t = await tiles.nth(i).locator('textarea.easy-input').boundingBox()
      report.push(
        `split tile ${i}: chat ${w}px, box ${Math.round(t!.width)}x${Math.round(t!.height)}`
      )
      console.log(report.at(-1))
    }
    for (const dark of [false, true]) {
      await theme(dark)
      if (OUT)
        await page.screenshot({ path: join(OUT, `window-split-${dark ? 'dark' : 'light'}.png`) })
    }

    console.log('REPORT\n' + report.join('\n'))
    console.log('PROBLEMS\n' + bad.join('\n'))
    if (!BEFORE) expect(bad).toEqual([])
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
