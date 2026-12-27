import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * ⌘K with Conductors and agents as themselves (2026-12-02, "cmd k should also show conductor and
 * agent. it should look a bit different" … "like support conductor natively please"), on a CLONE of
 * the person's real stores. COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite
 * (cloned here with cp -c, never written). PAL_PROJECT (default wepush) is the Conductor opened
 * behind the palette, PAL_QUERY (default "discve", the screenshot's typo) the search, PAL_EXPECT
 * (default "Creators discovery") the agent it must find. PAL_SHOTS=<folder> saves the empty box,
 * the search and the ask mode, light and dark. Launched through quiet-launch.cjs; a stand-in claude.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PAL_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.PAL_PROJECT ?? 'wepush'
const QUERY = process.env.PAL_QUERY ?? 'discve'
const EXPECT = process.env.PAL_EXPECT ?? 'Creators discovery'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

type Row = { section: string; kind: string; text: string; h: number }

async function rows(page: Page): Promise<Row[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.cmdk-item')].map((el) => ({
      section: el.closest<HTMLElement>('.cmdk-section')?.dataset.section ?? '',
      kind: el.dataset.kind ?? 'plain',
      text: el.innerText.replace(/\s+/g, ' ').trim(),
      h: Math.round(el.getBoundingClientRect().height)
    }))
  )
}

test('real data: ⌘K finds Conductors and agents and draws them as themselves', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-palette-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const conductors = page.getByTestId('sidebar-conductor-row')
    await expect(conductors.first()).toBeVisible({ timeout: 30_000 })
    await conductors
      .filter({ has: page.locator('.sidebar-conductor-name', { hasText: PROJECT }) })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await page.waitForTimeout(800)

    // What main sends, and how long it takes on the real stores.
    const dir = await page.evaluate(async () => {
      const t = performance.now()
      const d = await window.cove.conductorDirectory()
      const ms = performance.now() - t
      return {
        ms: Math.round(ms),
        conductors: d.length,
        agents: d.reduce((n, c) => n + c.agents.length, 0),
        closed: d.reduce((n, c) => n + c.agents.filter((a) => a.state === 'closed').length, 0),
        needsYou: d.reduce((n, c) => n + c.agents.filter((a) => a.state === 'needs-you').length, 0)
      }
    })
    console.log('directory', JSON.stringify(dir))
    expect(dir.conductors).toBeGreaterThan(0)

    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        window.cove.setTheme?.(d ? 'dark' : 'light')
      }, dark)
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }
    const openPalette = async (): Promise<void> => {
      // The menu's accelerator (a quiet run's window is never focused for a real ⌘K).
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
      })
      await page.waitForSelector('.cmdk-panel', { timeout: 5_000 })
      // The directory arrives a moment after the panel.
      await expect(
        page
          .locator(
            '.cmdk-section[data-section="Conductors"], .cmdk-section[data-section="Needs you"]'
          )
          .first()
      ).toBeVisible({ timeout: 5_000 })
    }

    // 1. The empty box: Needs you first (when anyone needs you), the Conductors as themselves.
    await openPalette()
    const empty = await rows(page)
    console.log(
      'empty',
      JSON.stringify(
        empty.map((r) => `${r.section} · ${r.kind} · ${r.text}`),
        null,
        1
      )
    )
    const sections = [...new Set(empty.map((r) => r.section))]
    if (dir.needsYou > 0) expect(sections[0]).toBe('Needs you')
    expect(empty.some((r) => r.kind === 'conductor' && /Conductor/.test(r.text))).toBe(true)
    // Every row one height, whatever its kind.
    expect(new Set(empty.map((r) => r.h)).size).toBe(1)
    await shoot('palette-empty')

    // 2. The screenshot's search: the agent, drawn as an agent, with its state and Conductor › project.
    const t0 = Date.now()
    await page.locator('.cmdk-input').fill(QUERY)
    const hit = page.locator('.cmdk-item[data-kind="agent"]', { hasText: EXPECT }).first()
    await expect(hit).toBeVisible({ timeout: 3_000 })
    console.log('search ms', Date.now() - t0)
    const found = await rows(page)
    console.log(
      'search',
      JSON.stringify(
        found.map((r) => `${r.section} · ${r.kind} · ${r.text}`),
        null,
        1
      )
    )
    await expect(hit.locator('.cr-icon')).toBeVisible()
    await expect(hit.locator('.cmdk-state')).toBeVisible()
    await expect(hit.locator('.cmdk-where')).toContainText(
      new RegExp(`Conductor\\s*›\\s*${PROJECT}`)
    )
    // Not a second time as a plain chat.
    expect(found.filter((r) => r.kind === 'plain' && r.text.includes(EXPECT))).toEqual([])
    await hit.hover()
    await page.mouse.move(10, 10)
    // Select it with the keyboard and show the footer's actions for it.
    const idx = Number(await hit.getAttribute('data-idx'))
    for (let i = 0; i < idx; i++) await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('cmdk-act-conductor')).toBeVisible()
    await expect(page.getByTestId('cmdk-act-beside')).toBeVisible()
    await shoot('palette-search')

    // 2b. A Conductor named in the query leads (2026-12-19, "crew" listed eight agents above the
    // opencrew Conductor: "maybe here still show conductor first"), and ↩ is one press away.
    const LEAD = process.env.PAL_LEAD_QUERY ?? 'crew'
    await page.locator('.cmdk-input').fill(LEAD)
    await page.waitForTimeout(300)
    const lead = await rows(page)
    console.log(
      'lead',
      JSON.stringify(
        lead.map((r) => `${r.section} · ${r.kind} · ${r.text}`),
        null,
        1
      )
    )
    if (lead.some((r) => r.section === 'Conductors')) {
      expect(lead[0].section).toBe('Conductors')
      expect(lead[0].kind).toBe('conductor')
      await expect(page.locator('.cmdk-item[data-idx="0"]')).toHaveAttribute(
        'data-kind',
        'conductor'
      )
      await expect(page.locator('.cmdk-item.active')).toHaveAttribute('data-idx', '0')
    }
    await shoot('palette-conductor-first')

    // 3. Typing speed on the real data: each keystroke re-ranks every agent.
    const typing = await page.evaluate(async (q) => {
      const input = document.querySelector<HTMLInputElement>('.cmdk-input')!
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      const times: number[] = []
      for (const text of [
        '',
        ...q.split('').map((_, i) => q.slice(0, i + 1)),
        'a',
        'e',
        'WD-',
        'release'
      ]) {
        const t = performance.now()
        set.call(input, text)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        times.push(Math.round(performance.now() - t))
      }
      return times
    }, QUERY)
    console.log('keystroke ms', JSON.stringify(typing))

    // 4. ↩ opens it the way a click in the agents list does: the Conductor with that agent open.
    await page.locator('.cmdk-input').fill(QUERY)
    await expect(hit).toBeVisible()
    for (let i = 0; i < Number(await hit.getAttribute('data-idx')); i++)
      await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.locator('.cmdk-panel')).toHaveCount(0)
    // The agent's full chat (as "Open as full chat"), not the inspector beside Main.
    await expect(page.getByTestId('conductor-panel').filter({ visible: true })).toHaveCount(0, {
      timeout: 10_000
    })
    await expect(page.getByTestId('conductor-inspector')).toHaveCount(0)
    await page.waitForTimeout(1500)
    if (OUT) await page.screenshot({ path: join(OUT, 'palette-enter-full-chat.png') })
    // Back to the Conductor: ⌘⇧C.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu:conductor')
    })
    await expect(page.getByTestId('conductor-panel').filter({ visible: true })).toHaveCount(1, {
      timeout: 10_000
    })
    await page.waitForTimeout(1200)
    if (OUT) await page.screenshot({ path: join(OUT, 'palette-back-to-conductor.png') })

    // 5. ⌥↩: its Conductor, nothing open over it.
    await openPalette()
    await page.locator('.cmdk-input').fill(QUERY)
    await expect(hit).toBeVisible()
    for (let i = 0; i < Number(await hit.getAttribute('data-idx')); i++)
      await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Alt+Enter')
    await expect(page.locator('.cmdk-panel')).toHaveCount(0)
    await expect(page.getByTestId('conductor-inspector')).toHaveCount(0, { timeout: 10_000 })

    // 6. Ask the Conductor: ⇥ on the Conductor row, type, ↩ sends it into its chat.
    await openPalette()
    await page.locator('.cmdk-input').fill(PROJECT)
    const crow = page.locator('.cmdk-item[data-kind="conductor"]', { hasText: PROJECT }).first()
    await expect(crow).toBeVisible()
    for (let i = 0; i < Number(await crow.getAttribute('data-idx')); i++)
      await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('cmdk-scope')).toContainText(PROJECT)
    const ask = `palette e2e: which agents need me? ${Date.now()}`
    await page.locator('.cmdk-input').fill(ask)
    await expect(page.locator('.cmdk-item[data-kind="send"]')).toContainText(ask)
    await shoot('palette-ask')
    // ⌫ on an empty box leaves the ask mode; ⇥ comes back.
    await page.locator('.cmdk-input').fill('')
    await page.keyboard.press('Backspace')
    await expect(page.getByTestId('cmdk-scope')).toHaveCount(0)
    await page.locator('.cmdk-input').fill(PROJECT)
    for (let i = 0; i < Number(await crow.getAttribute('data-idx')); i++)
      await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Tab')
    await page.locator('.cmdk-input').fill(ask)
    await page.keyboard.press('Enter')
    await expect(page.locator('.cmdk-panel')).toHaveCount(0)
    await expect(page.locator('.easy-user', { hasText: ask }).first()).toBeVisible({
      timeout: 15_000
    })
  } finally {
    await app.close()
  }
})
