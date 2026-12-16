import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, copyFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: archiving chats (main/chat-archive.ts, ArchivedView, lib/archived.ts).
 * COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite, cloned per run (`cp -c`).
 * ARCHIVE_SHOTS=<folder> keeps the pictures. ARCHIVE_PROJECT: the project used (default wepush).
 *
 * Archive from ⌘K and from the chat menu's IPC (the native menu cannot be clicked from a test),
 * the chats leave Recents, Favorites and the project, the toast says so with Undo, the sidebar's
 * Archived row counts them, the view lists and searches them, opening one keeps it archived with a
 * chip, Unarchive puts it back, and a message sent to an archived chat brings it back. Light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ARCHIVE_SHOTS
const PROJECT = process.env.ARCHIVE_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-a', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

/** Chats of the sidebar (every list), by id. */
const inSidebar = (page: Page, id: string): Promise<number> =>
  page.locator(`.sidebar [data-split-chat="${id}"]:not(.sidebar-item)`).count()

test('real data: archive chats, find them, open, unarchive, a message brings one back', async () => {
  test.setTimeout(400_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-archive-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-archive-data-'))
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
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('sidebar.recentsCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.waitForTimeout(1500)
    // The sidebar is see-through onto macOS's vibrancy, which a page capture does not have: a
    // flat colour stands in for it in the pictures (as browser-switch-real.spec.ts does).
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        let st = document.getElementById('e2e-vibrancy') as HTMLStyleElement | null
        if (!st) {
          st = document.createElement('style')
          st.id = 'e2e-vibrancy'
          document.head.appendChild(st)
        }
        st.textContent = `.sidebar{background:${d ? '#26272e' : '#ececef'}!important}`
      }, dark)
    // ⌘K is a menu accelerator: the menu sends this to the window.
    const palette = async (): Promise<void> => {
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.send('menu:command-palette')
      )
      await page.waitForTimeout(300)
    }
    const shoot = async (name: string): Promise<void> => {
      if (OUT) await page.screenshot({ path: join(OUT, `${name}.png`) })
    }
    const both = async (name: string): Promise<void> => {
      await theme(false)
      await page.waitForTimeout(150)
      await shoot(`${name}-light`)
      await theme(true)
      await page.waitForTimeout(150)
      await shoot(`${name}-dark`)
      await theme(false)
    }

    // The project and its plain chats (not a Conductor's), newest first: the ones Recents shows.
    const picked = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === name)
      if (!ws) return null
      const all = await window.cove.chatListAll()
      // Plain chats (no Conductor's), newest first: what Recents lists. The project's first.
      const mains = new Set(all.map((c) => c.conductorParentId).filter(Boolean))
      const chats = all
        .filter((c) => !c.conductorParentId && !c.conductorClosedAt && !mains.has(c.id) && !c.incognito)
        .sort((a, b) => Number(b.workspaceId === ws.id) - Number(a.workspaceId === ws.id))
        .sort((a, b) => b.updatedAt - a.updatedAt)
      return { ws: ws.id, total: all.length, ids: chats.slice(0, 6).map((c) => [c.id, c.title]) }
    }, PROJECT)
    expect(picked, `project ${PROJECT} in the copy`).not.toBeNull()
    report.push(`chats in the copy: ${picked!.total}; plain chats used: ${picked!.ids.map(([, t]) => t).join(' | ')}`)
    const ids = picked!.ids.map(([id]) => id as string)
    expect(ids.length).toBeGreaterThanOrEqual(4)

    // Open the project on its newest chat; the Archived row is not there while nothing is archived.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:close-dashboard')))
    await page.locator(`.sidebar-recents [data-split-chat="${ids[0]}"]`).first().click()
    await page.waitForTimeout(1200)
    await expect(page.getByTestId('sidebar-archived')).toHaveCount(0)

    // Hover ⋯ on a Recents row.
    const recentRow = page.locator('.sidebar-recents .activity-row').first()
    if (await recentRow.count()) {
      await recentRow.hover()
      await expect(recentRow.getByTestId('chat-row-more')).toBeVisible()
      await both('1-hover-more')
    }
    const before = await Promise.all(ids.map((id) => inSidebar(page, id)))
    const rowsBefore = new Map(ids.map((id, i) => [id, before[i]]))
    report.push(`in the sidebar before: ${before.join(', ')}`)

    // ⌘K → Archive chat, on the chat on screen.
    const onScreen = await page
      .locator('.workspace-chat, .workspace-title')
      .last()
      .textContent({ timeout: 5000 })
      .catch(() => '?')
    report.push(`chat on screen: ${onScreen}`)
    await palette()
    await page.locator('.cmdk-input').fill('Archive chat')
    await page.waitForTimeout(300)
    await both('2-cmdk-archive')
    await page.locator('.cmdk-panel, [role="dialog"]').getByText('Archive chat', { exact: true }).last().click()
    await expect(page.getByTestId('archive-toast')).toBeVisible()
    await both('3-toast')
    const viaPalette = await page.evaluate(() => window.cove.chatArchivedList())
    expect(viaPalette.length).toBe(1)
    const firstArchived = viaPalette[0].id
    report.push(`⌘K archived: ${viaPalette[0].title}`)

    // Three more, as the chat menu's Archive does.
    // The ones the sidebar listed first, so coming back is something to see.
    const more = ids
      .filter((id) => id !== firstArchived)
      .sort((a, b) => (rowsBefore.get(b) ?? 0) - (rowsBefore.get(a) ?? 0))
      .slice(0, 3)
    report.push(`archived by the menu's path: ${more.map((id) => rowsBefore.get(id)).join(', ')} rows each before`)
    for (const id of more) await page.evaluate((id) => window.cove.chatArchive([id], true), id)
    await page.waitForTimeout(1500)
    const archivedNow = [firstArchived, ...more]
    for (const id of archivedNow) {
      const where = await page.evaluate(
        (id) =>
          // A project row is the folder's own chat: the project stays, the conversation leaves.
          [...document.querySelectorAll(`.sidebar [data-split-chat="${id}"]:not(.sidebar-item)`)].map(
            (e) =>
              `${e.className} in ${e.parentElement?.closest('[class*="sidebar-"]')?.className} "${(e as HTMLElement).innerText.slice(0, 40)}"`
          ),
        id
      )
      expect(where, `${id} out of the sidebar`).toEqual([])
    }
    await expect(page.getByTestId('sidebar-archived')).toContainText('4')
    // Never on screen after its archive (moved on to another chat).
    const shown = await page
      .locator('.workspace-chat, .workspace-title')
      .last()
      .textContent({ timeout: 5000 })
      .catch(() => '?')
    report.push(`after archiving, on screen: ${shown}`)
    await both('4-sidebar-after')

    // The Archived view.
    await page.getByTestId('sidebar-archived').click()
    await expect(page.getByTestId('archived-view')).toBeVisible()
    await expect(page.locator('.arc-row')).toHaveCount(4)
    await both('5-archived-view')
    // Search.
    const word = ((picked!.ids.find(([id]) => id === more[0])?.[1] as string) || '').split(/\s+/)[0]
    if (word) {
      await page.locator('.arc-search').fill(word)
      await page.waitForTimeout(150)
      const n = await page.locator('.arc-row').count()
      report.push(`search "${word}": ${n} of 4`)
      expect(n).toBeGreaterThanOrEqual(1)
      await shoot('6-archived-search-light')
      await page.locator('.arc-search').fill('')
    }
    // ⌘K finds archived chats too, marked.
    const title2 = picked!.ids.find(([id]) => id === more[1])?.[1] as string
    if (title2) {
      await palette()
      await page.locator('.cmdk-input').fill(title2.slice(0, 24))
      await page.waitForTimeout(300)
      const marked = await page.locator('text=/Archived ·/').count()
      report.push(`⌘K "${title2.slice(0, 24)}": archived rows marked: ${marked}`)
      expect(marked).toBeGreaterThanOrEqual(1)
      await shoot('7-cmdk-finds-archived-light')
      await page.locator('.cmdk-input').press('Escape')
    }

    // Open one: it stays archived, the toolbar says so.
    await page.locator(`.arc-row[data-chat-id="${more[0]}"] .arc-open`).click()
    await expect(page.getByTestId('archived-chip')).toBeVisible({ timeout: 10_000 })
    expect((await page.evaluate(() => window.cove.chatArchivedList())).length).toBe(4)
    await both('8-open-archived')

    // Unarchive from the view: back in the lists.
    await page.getByTestId('sidebar-archived').click()
    const row = page.locator(`.arc-row[data-chat-id="${more[1]}"]`)
    await row.hover()
    await row.getByTestId('unarchive').click()
    await expect(page.locator('.arc-row')).toHaveCount(3)
    await page.waitForTimeout(1200)
    // Back where it was: the same rows as before it was archived.
    expect(await inSidebar(page, more[1])).toBe(rowsBefore.get(more[1]))
    await expect(page.getByTestId('sidebar-archived')).toContainText('3')
    report.push('Unarchive: back in the sidebar')

    // A message to an archived chat brings it back.
    await page.locator(`.arc-row[data-chat-id="${more[0]}"] .arc-open`).click()
    await expect(page.getByTestId('archived-chip')).toBeVisible({ timeout: 10_000 })
    const box = page.locator('textarea.easy-input:visible').first()
    await box.click()
    await box.fill('archive test: bring this back')
    await box.press('Enter')
    await expect(page.getByTestId('archived-chip')).toHaveCount(0, { timeout: 20_000 })
    const left = await page.evaluate(() => window.cove.chatArchivedList())
    expect(left.map((r) => r.id)).not.toContain(more[0])
    report.push(`message sent: back in the lists; archived left ${left.length}`)
    await both('9-message-brings-back')

    // Undo from the toast.
    await page.evaluate((id) => window.cove.chatArchive([id], true), ids[4] ?? more[2])
    await expect(page.getByTestId('archive-toast')).toBeVisible()
    await page.getByTestId('archive-toast').getByText('Undo').click()
    await page.waitForTimeout(500)
    expect((await page.evaluate(() => window.cove.chatArchivedList())).length).toBe(left.length)
    report.push('toast Undo: brought back')
  } finally {
    console.log('ARCHIVE REPORT\n' + report.join('\n'))
    if (OUT) writeFileSync(join(OUT, 'report.txt'), report.join('\n') + '\n')
    await app.close().catch(() => undefined)
  }
})
