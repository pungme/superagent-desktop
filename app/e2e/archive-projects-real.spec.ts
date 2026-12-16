import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, copyFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: archiving whole projects (main/chat-archive.ts setProjectArchived, store.ts
 * archiveProject, index.ts archiveProjectChecked, ArchivedView's Projects, ArchiveToast).
 * COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite, cloned per run (`cp -c`).
 * ARCPROJ_SHOTS=<folder> keeps the pictures. ARCPROJ_PROJECT: a project with a Conductor (default
 * wepush).
 *
 * A project with a Conductor is archived (the project menu's path: its IPC; the native menu cannot
 * be clicked from a test): it leaves the projects, the Conductor rows and Recents, nothing is
 * deleted, the toast offers Undo, the Archived view lists it under Projects, Unarchive brings it
 * back whole. ⌘K "Archive project" on another one, then Undo. A project whose chat is working is
 * refused with the reason. Light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ARCPROJ_SHOTS
const PROJECT = process.env.ARCPROJ_PROJECT ?? 'wepush'

// A turn that never ends: a chat sent to stays "working".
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

const projectRows = (page: Page, name: string): Promise<number> =>
  page.locator('.sidebar .sidebar-item-name', { hasText: new RegExp(`^${name}$`) }).count()

test('real data: archive a project, find it, unarchive, Undo, refused while working', async () => {
  test.setTimeout(400_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-arcproj-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-arcproj-data-'))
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

    const facts = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const all = tree.flatMap((g) => g.workspaces)
      const ws = all.find((w) => w.name === name)
      const chats = await window.cove.chatListAll()
      const per = (id: string): number => chats.filter((c) => c.workspaceId === id).length
      // Two more plain folder projects with chats: one for ⌘K + Undo, one to make busy.
      const others = all
        .filter((w) => w.id !== ws?.id && w.kind !== 'browser' && !w.conductorChatId && per(w.id) > 0)
        .map((w) => ({ id: w.id, name: w.name, chats: per(w.id) }))
      return {
        projects: all.length,
        ws: ws ? { id: ws.id, name: ws.name, conductor: Boolean(ws.conductorChatId), chats: per(ws.id) } : null,
        others
      }
    }, PROJECT)
    expect(facts.ws, `project ${PROJECT} in the copy`).not.toBeNull()
    expect(facts.others.length).toBeGreaterThanOrEqual(2)
    const A = facts.ws!
    const [B, C] = facts.others
    report.push(`projects: ${facts.projects}; ${A.name}: ${A.chats} chats, Conductor ${A.conductor}`)
    report.push(`⌘K/Undo: ${B.name} (${B.chats} chats); busy: ${C.name} (${C.chats} chats)`)

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:close-dashboard')))
    expect(await projectRows(page, A.name)).toBeGreaterThanOrEqual(1)
    const conductorRowsBefore = await page.locator(`.sidebar [data-ws="${A.id}"]`).count()
    report.push(`before: project rows ${await projectRows(page, A.name)}, Conductor rows ${conductorRowsBefore}`)

    // The hover ⋯ on the project row (its menu now has Archive Project).
    const row = page.locator('.sidebar-item', {
      has: page.locator('.sidebar-item-name', { hasText: new RegExp(`^${A.name}$`) })
    }).first()
    await row.hover()
    await expect(row.getByTestId('project-row-more')).toBeVisible()
    await both('1-project-hover-more')

    // Archive the project with the Conductor.
    const res = await page.evaluate((id) => window.cove.projectArchive(id, true), A.id)
    report.push(`archive ${A.name}: ${JSON.stringify(res)}`)
    expect(res.ok).toBe(true)
    await expect(page.getByTestId('archive-toast')).toContainText(A.name)
    await page.waitForTimeout(1200)
    expect(await projectRows(page, A.name)).toBe(0)
    expect(await page.locator(`.sidebar [data-ws="${A.id}"]`).count()).toBe(0)
    const leftover = await page.evaluate(async (id) => {
      const chats = await window.cove.chatListAll()
      const tree = await window.cove.storeTree()
      return {
        chats: chats.filter((c) => c.workspaceId === id).length,
        inTree: tree.flatMap((g) => g.workspaces).some((w) => w.id === id)
      }
    }, A.id)
    expect(leftover).toEqual({ chats: 0, inTree: false })
    report.push(`after: no project row, no Conductor row, 0 chats listed, not in the tree`)
    await both('2-toast-project-archived')

    // ⌘K: no chats of it, and "Archive project" offers the others.
    await palette()
    await page.locator('.cmdk-input').fill(A.name)
    await page.waitForTimeout(300)
    const hits = await page.locator('.cmdk-panel, [role="dialog"]').getByText(A.name).count()
    report.push(`⌘K "${A.name}": rows naming it ${hits}`)
    await page.locator('.cmdk-input').fill('Archive project')
    await page.waitForTimeout(300)
    await both('3-cmdk-archive-project')
    await page.locator('.cmdk-input').fill(`Archive project ${B.name}`)
    await page.waitForTimeout(300)
    await page.locator('.cmdk-panel, [role="dialog"]').getByText('Archive project', { exact: true }).first().click()
    await expect(page.getByTestId('archive-toast')).toContainText(B.name)
    await page.waitForTimeout(800)
    const listed = await page.evaluate(() => window.cove.projectArchivedList())
    report.push(`archived projects now: ${listed.map((p) => `${p.name} (${p.chats} chats${p.hasConductor ? ', Conductor' : ''})`).join(', ')}`)
    expect(listed.map((p) => p.id).sort()).toEqual([A.id, B.id].sort())

    // The Archived view: Projects section.
    await expect(page.getByTestId('sidebar-archived')).toContainText('2')
    await page.getByTestId('sidebar-archived').click()
    await expect(page.getByTestId('archived-projects')).toBeVisible()
    await expect(page.locator('[data-testid="archived-projects"] .arc-row')).toHaveCount(2)
    await both('4-archived-view-projects')

    // Undo from the toast brings B back (re-archive it so the toast is fresh).
    await page.evaluate((id) => window.cove.projectArchive(id, false), B.id)
    await page.waitForTimeout(500)
    await page.evaluate((id) => window.cove.projectArchive(id, true), B.id)
    await expect(page.getByTestId('archive-toast')).toContainText(B.name)
    await page.getByTestId('archive-toast').getByText('Undo').click()
    await page.waitForTimeout(1200)
    expect(await projectRows(page, B.name)).toBeGreaterThanOrEqual(1)
    report.push('toast Undo: project back in the sidebar')

    // Unarchive A from the view: the project, its chats and its Conductor are back.
    await page.getByTestId('sidebar-archived').click()
    const arow = page.locator(`[data-project-id="${A.id}"]`)
    await arow.hover()
    await arow.getByTestId('unarchive-project').click()
    await page.waitForTimeout(1500)
    expect(await projectRows(page, A.name)).toBeGreaterThanOrEqual(1)
    const back = await page.evaluate(
      async (id) => (await window.cove.chatListAll()).filter((c) => c.workspaceId === id).length,
      A.id
    )
    expect(back).toBe(A.chats)
    expect(await page.locator(`.sidebar [data-ws="${A.id}"]`).count()).toBe(conductorRowsBefore)
    report.push(`Unarchive: ${back} chats back, Conductor rows ${conductorRowsBefore}`)
    await both('5-unarchived')

    // Refused while working: send a message in C's chat (the stand-in never ends its turn).
    await page.locator('.sidebar .sidebar-item-name', { hasText: new RegExp(`^${C.name}$`) }).first().click()
    await page.waitForTimeout(1500)
    const box = page.locator('textarea.easy-input:visible').first()
    await box.click()
    await box.fill('archive test: keep working')
    await box.press('Enter')
    await page.waitForTimeout(2500)
    const refused = await page.evaluate((id) => window.cove.projectArchive(id, true), C.id)
    report.push(`archive ${C.name} while working: ${JSON.stringify(refused)}`)
    expect(refused.ok).toBe(false)
    await expect(page.getByTestId('archive-toast')).toContainText("Can't archive")
    expect(await projectRows(page, C.name)).toBeGreaterThanOrEqual(1)
    await both('6-refused-working')
  } finally {
    console.log('ARCPROJ REPORT\n' + report.join('\n'))
    if (OUT) writeFileSync(join(OUT, 'report.txt'), report.join('\n') + '\n')
    await app.close().catch(() => undefined)
  }
})
