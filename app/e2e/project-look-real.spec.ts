import { test, expect, _electron as electron, type Page, type ElectronApplication } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * A project's name and icon, changed by an agent's tool and by hand, on a CLONE of the person's real
 * stores (COVE_PERF_DATA = a folder with cove.db + transcripts.sqlite; never the live files).
 * LOOK_PROJECT (default supercrew, a project with a Conductor); LOOK_SHOTS=<folder> saves light and
 * dark pictures of the window, the sidebar card and the Conductor header before and after.
 *
 * Checks: (1) Main's `app_rename_project` + `app_set_project_icon` (over MCP, as Claude Code calls
 * them) change the sidebar card, the header and the icon at once, put one receipt line in Main's
 * chat, and leave the folder's path as it was; (2) the card's menu → Name and Icon… opens the sheet,
 * letters on a colour and a name save; a dropped picture saves; (3) Undo puts the previous look back;
 * (4) "Use the folder's name" + "Folder's own" go back to the folder's name and icon.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LOOK_SHOTS
const PROJECT = process.env.LOOK_PROJECT ?? 'supercrew'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: a project is renamed and gets a new icon, by an agent and by hand', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-look-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const [wsId, path, mainChat] = execFileSync('sqlite3', [
    join(data, 'cove.db'),
    `select id, path, conductorChatId from workspaces where name='${PROJECT}'`
  ])
    .toString()
    .trim()
    .split('|')
  expect(wsId, `${PROJECT} in the copy`).toBeTruthy()
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app: ElectronApplication = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  const tool = async (name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> => {
    const url = readFileSync(urlFile, 'utf8')
    const res = await fetch(`${url}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(mainChat)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    })
    const text = await res.text()
    const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6))
    if (json.error) throw new Error(json.error.message)
    return {
      text: (json.result.content as { text?: string }[]).map((c) => c.text ?? '').join('\n'),
      isError: !!json.result.isError
    }
  }
  // The sidebar is see-through (vibrancy); a quiet run has nothing behind it, so give it the window's backdrop.
  const theme = (page: Page, dark: boolean): Promise<void> =>
    page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      let st = document.getElementById('look-backdrop')
      if (!st) {
        st = document.createElement('style')
        st.id = 'look-backdrop'
        document.head.appendChild(st)
      }
      st.textContent = `.sidebar{background:${d ? '#26272e' : '#ececef'}!important}`
    }, dark)
  const card = (page: Page): ReturnType<Page['locator']> => page.locator(`[data-testid=sidebar-conductor-row][data-ws="${wsId}"]`)
  const shoot = async (page: Page, name: string): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const dark of [false, true]) {
      await theme(page, dark)
      await page.waitForTimeout(400)
      const t = dark ? 'dark' : 'light'
      await page.screenshot({ path: join(OUT, `${name}-${t}.png`) })
      await card(page).first().screenshot({ path: join(OUT, `${name}-card-${t}.png`) }).catch(() => {})
      await page
        .locator('[data-testid=conductor-mainhead]:visible')
        .first()
        .screenshot({ path: join(OUT, `${name}-header-${t}.png`) })
        .catch(() => {})
    }
    await theme(page, false)
  }
  const look = (page: Page): Promise<Record<string, unknown>> =>
    page.evaluate(async (id) => {
      const card = document.querySelector<HTMLElement>(`[data-testid=sidebar-conductor-row][data-ws="${id}"]`)
      const head = document.querySelector<HTMLElement>('[data-testid=conductor-mainhead]')
      const l = await window.cove.projectLookGet(id)
      return {
        card: card?.querySelector('.sidebar-conductor-name')?.textContent ?? null,
        cardImg: card?.querySelector('img')?.getAttribute('src')?.slice(-40) ?? null,
        head: head?.innerText.split('\n')[0] ?? null,
        headImg: head?.querySelector('img')?.getAttribute('src')?.slice(-40) ?? null,
        name: l?.name,
        icon: l?.icon ? l.icon.slice(-40) : null,
        path: l?.path,
        canUndo: l?.canUndo
      }
    }, wsId)

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    await expect(card(page).first()).toBeVisible({ timeout: 30_000 })
    await card(page).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-mainhead]:visible')).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1500)
    const before = await look(page)
    console.log('LOOK before', before)
    expect(before.card).toBe(PROJECT)
    await shoot(page, '1-before')

    // (1) The Conductor does it itself, over its own tools.
    const r1 = await tool('app_rename_project', { name: 'opencrew' })
    console.log('LOOK tool rename:', r1.text)
    expect(r1.isError).toBe(false)
    expect(r1.text).toContain(`Renamed ${PROJECT} to opencrew`)
    const r2 = await tool('app_set_project_icon', { project: 'opencrew', emoji: '🎬', color: 'purple' })
    console.log('LOOK tool icon:', r2.text)
    expect(r2.isError).toBe(false)
    const bad = await tool('app_set_project_icon', { letters: 'TOOLONG' })
    expect(bad.isError).toBe(true)
    await expect.poll(async () => (await look(page)).card, { timeout: 10_000 }).toBe('opencrew')
    const afterTool = await look(page)
    console.log('LOOK after tool', afterTool)
    expect(afterTool.head).toContain('opencrew')
    expect(afterTool.path).toBe(path)
    expect(afterTool.cardImg).not.toBe(before.cardImg)
    expect(afterTool.cardImg).toBe(afterTool.icon)
    expect(afterTool.headImg).toBe(afterTool.icon)
    await expect(page.getByText(`Renamed ${PROJECT} to opencrew`).first()).toBeVisible({ timeout: 10_000 })
    await shoot(page, '2-after-tool')

    // (2) By hand: the card's menu → Name and Icon…
    await card(page).first().click({ button: 'right' })
    await page.locator('[data-testid=ctx-menu] .ctx-row', { hasText: 'Name and Icon…' }).click()
    const sheet = page.getByTestId('project-look')
    await expect(sheet).toBeVisible()
    await page.waitForTimeout(400)
    if (OUT)
      for (const dark of [false, true]) {
        await theme(page, dark)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(OUT, `3-sheet-${dark ? 'dark' : 'light'}.png`) })
      }
    await theme(page, false)
    await sheet.locator('#pl-name-input').fill('OpenCrew')
    await sheet.getByRole('tab', { name: 'Letters' }).click()
    await sheet.getByLabel('Letters').fill('oc')
    await sheet.getByRole('radio', { name: 'green' }).click()
    if (OUT) await sheet.screenshot({ path: join(OUT, '4-sheet-letters-light.png') })
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect(sheet).toHaveCount(0)
    await expect.poll(async () => (await look(page)).card, { timeout: 10_000 }).toBe('OpenCrew')
    const afterHand = await look(page)
    expect(afterHand.icon).not.toBe(afterTool.icon)
    expect(afterHand.cardImg).toBe(afterHand.icon)
    await shoot(page, '5-after-hand')

    // A dropped picture.
    await card(page).first().click({ button: 'right' })
    await page.locator('[data-testid=ctx-menu] .ctx-row', { hasText: 'Name and Icon…' }).click()
    await expect(sheet).toBeVisible()
    await sheet.getByRole('tab', { name: 'Picture' }).click()
    const dropped = await page.evaluate(async () => {
      const c = document.createElement('canvas')
      c.width = 512
      c.height = 512
      const g = c.getContext('2d')!
      g.fillStyle = '#ff7a00'
      g.fillRect(0, 0, 512, 512)
      g.fillStyle = '#fff'
      g.beginPath()
      g.arc(256, 256, 150, 0, Math.PI * 2)
      g.fill()
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'))
      const dt = new DataTransfer()
      dt.items.add(new File([blob], 'logo.png', { type: 'image/png' }))
      const target = document.querySelector('[data-testid=project-look]')!
      for (const type of ['dragenter', 'dragover', 'drop'])
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
      return true
    })
    expect(dropped).toBe(true)
    await expect(sheet.locator('.pl-drop img')).toBeVisible()
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect(sheet).toHaveCount(0)
    await page.waitForTimeout(500)
    const afterDrop = await look(page)
    expect(afterDrop.icon).not.toBe(afterHand.icon)
    expect(afterDrop.cardImg).toBe(afterDrop.icon)
    await shoot(page, '6-after-drop')

    // (3) Undo: the letters come back.
    await card(page).first().click({ button: 'right' })
    await page.locator('[data-testid=ctx-menu] .ctx-row', { hasText: 'Name and Icon…' }).click()
    await sheet.getByRole('button', { name: 'Undo last change' }).click()
    await expect(sheet).toHaveCount(0)
    await expect.poll(async () => (await look(page)).icon, { timeout: 10_000 }).toBe(afterHand.icon)

    // (4) Back to the folder's own name and icon.
    await card(page).first().click({ button: 'right' })
    await page.locator('[data-testid=ctx-menu] .ctx-row', { hasText: 'Name and Icon…' }).click()
    await sheet.getByRole('button', { name: "Use the folder's name" }).click()
    await sheet.getByRole('tab', { name: "Folder's own" }).click()
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect.poll(async () => (await look(page)).card, { timeout: 10_000 }).toBe(PROJECT)
    const reset = await look(page)
    console.log('LOOK reset', reset)
    expect(reset.icon).toBeNull()
    expect(reset.path).toBe(path)
    await shoot(page, '7-reset')

    // A plain project row's hover ⋯ opens the same menu, with Name and Icon….
    const row = page.locator('.sidebar-item:has([data-testid=project-row-more])').first()
    await row.scrollIntoViewIfNeeded()
    await row.hover()
    const more = row.getByTestId('project-row-more')
    await expect(more).toBeVisible()
    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      await row.screenshot({ path: join(OUT, '8-row-hover-light.png') })
    }
    await more.click()
    await expect(page.locator('[data-testid=ctx-menu] .ctx-row', { hasText: 'Name and Icon…' })).toBeVisible()
    if (OUT) await page.screenshot({ path: join(OUT, '8-row-menu-light.png') })
    await page.locator('[data-testid=ctx-menu] .ctx-row', { hasText: 'Name and Icon…' }).click()
    await expect(page.getByTestId('project-look')).toBeVisible()
    await page.getByTestId('project-look').getByRole('button', { name: 'Cancel' }).click()
  } finally {
    await app.close().catch(() => {})
  }
})
