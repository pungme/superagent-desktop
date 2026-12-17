import { test, expect, _electron as electron, type Page, type ElectronApplication } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'

/**
 * The rest of Superagent's features as agent tools (main/app-tools-more.ts, 2026-12-17), each called
 * over MCP as Claude Code calls it, on a CLONE of the person's real stores (COVE_PERF_DATA = a folder
 * with cove.db + transcripts.sqlite; never the live files), in a quiet run (no window on screen).
 * TOOLS_SHOTS=<folder> saves light and dark pictures; TOOLS_PROJECT is the calling chat's project
 * (default superagent: its Main, else its newest chat).
 *
 * Each tool's effect is read back from the window's own IPC (the same the sidebar reads) or the copy's
 * database, deletions are refused on a no and done on a yes, and the sealed settings stay sealed.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TOOLS_SHOTS
const PROJECT = process.env.TOOLS_PROJECT ?? 'superagent'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: every new app tool does what its button does, over MCP', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-tools-more-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  const q = (sql: string): string => execFileSync('sqlite3', [db, sql]).toString().trim()
  const [wsId, mainChat] = q(`select id, conductorChatId from workspaces where name='${PROJECT}' and archivedAt is null limit 1`).split('|')
  expect(wsId, `${PROJECT} in the copy`).toBeTruthy()
  const caller = mainChat || q(`select id from chats where workspaceId='${wsId}' order by updatedAt desc limit 1`)
  // Another project's chat to act on (never the caller), and its project's name.
  const [target, targetWs, targetProject] = q(
    `select c.id, c.workspaceId, w.name from chats c join workspaces w on w.id=c.workspaceId
     where c.workspaceId != '${wsId}' and w.kind != 'browser' and w.id != '__desktop_chat__' and w.archivedAt is null and c.archivedAt is null
       and (select count(*) from workspaces x where x.name = w.name) = 1
       and (c.cwd is null or c.cwd not like '%worktree%') and c.title is not null
       and c.conductorParentId is null and c.id not in (select conductorChatId from workspaces where conductorChatId is not null)
     order by c.updatedAt desc limit 1`
  ).split('|')
  expect(target).toBeTruthy()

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
  const tool = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> => {
    const url = readFileSync(urlFile, 'utf8')
    const res = await fetch(`${url}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(caller)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    })
    const text = await res.text()
    const json = JSON.parse(text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6))
    if (json.error) throw new Error(json.error.message)
    return { text: (json.result.content as { text?: string }[]).map((c) => c.text ?? '').join('\n'), isError: !!json.result.isError }
  }
  /** A tool that asks the person: answer every open card with yes or no until it returns. */
  const answered = async (yes: boolean, p: Promise<{ text: string; isError: boolean }>): Promise<{ text: string; isError: boolean }> => {
    let done = false
    void p.finally(() => (done = true))
    await expect
      .poll(async () => {
        await app.evaluate(({ ipcMain }, y) => {
          for (let n = 1; n <= 200; n++) ipcMain.emit('guardrail:resolve', {}, `gate-${n}`, y, false)
        }, yes)
        return done
      }, { timeout: 20_000 })
      .toBe(true)
    return p
  }
  const log: string[] = []
  const say = (name: string, r: { text: string; isError: boolean }): void => {
    log.push(`## ${name}${r.isError ? ' (error)' : ''}\n${r.text}\n`)
  }
  const shoot = async (page: Page, name: string): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const dark of [false, true]) {
      await page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        let st = document.getElementById('tm-backdrop')
        if (!st) {
          st = document.createElement('style')
          st.id = 'tm-backdrop'
          document.head.appendChild(st)
        }
        st.textContent = `.sidebar{background:${d ? '#26272e' : '#ececef'}!important}`
      }, dark)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
    }
  }

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.whatsNewSeen', JSON.stringify(['*']))
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)

    // ── Every new tool is listed for an ordinary chat.
    const url = readFileSync(urlFile, 'utf8')
    const listed = await (
      await fetch(`${url}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(caller)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      })
    ).text()
    for (const n of [
      'app_group', 'app_add_project', 'app_delete_project', 'app_routine_edit', 'app_split',
      'app_mark_chat', 'app_clean_disk',
      'app_archive_chat', 'app_archived', 'app_favorite_chat', 'app_duplicate_chat', 'app_move_chat',
      'app_workspaces', 'app_workspace', 'app_archive_project', 'app_board_remove', 'contacts_remove',
      'app_skills', 'app_about', 'app_set_setting'
    ])
      expect(listed, n).toContain(`"${n}"`)

    const realProjects = q(`select count(*) from workspaces`)
    // ── Workspaces: list, create, rename, assign a project, switch, delete (asked).
    let r = await tool('app_workspaces')
    say('app_workspaces', r)
    expect(r.text).toContain('(on screen)')
    const spacesBefore = (await page.evaluate(() => window.cove.spacesList())).spaces.length
    r = await tool('app_workspace', { action: 'create', name: 'Tool test' })
    say('app_workspace create', r)
    expect((await page.evaluate(() => window.cove.spacesList())).spaces.map((s) => s.name)).toContain('Tool test')
    r = await tool('app_workspace', { action: 'rename', workspace: 'Tool test', name: 'Tool test 2' })
    say('app_workspace rename', r)
    expect(r.isError).toBe(false)
    r = await tool('app_workspace', { action: 'assign', workspace: 'Tool test 2', project: targetProject })
    say('app_workspace assign', r)
    expect(r.isError).toBe(false)
    r = await tool('app_workspace', { action: 'switch', workspace: 'Tool test 2' })
    say('app_workspace switch', r)
    await expect
      .poll(async () => (await page.evaluate(() => window.cove.storeTree())).flatMap((g) => g.workspaces.map((w) => w.name)))
      .toContain(targetProject)
    await page.waitForTimeout(800)
    await shoot(page, '01-workspace-switched')
    r = await answered(false, tool('app_workspace', { action: 'delete', workspace: 'Tool test 2' }))
    say('app_workspace delete (no)', r)
    expect(r.text).toContain('did not allow')
    expect((await page.evaluate(() => window.cove.spacesList())).spaces.length).toBe(spacesBefore + 1)
    r = await answered(true, tool('app_workspace', { action: 'delete', workspace: 'Tool test 2' }))
    say('app_workspace delete (yes)', r)
    expect((await page.evaluate(() => window.cove.spacesList())).spaces.length).toBe(spacesBefore)
    // Its project went back to a workspace, nothing deleted.
    expect(q(`select count(*) from workspaces where id='${targetWs}'`)).toBe('1')
    await tool('app_workspace', { action: 'switch', workspace: q(`select name from spaces where id = (select spaceId from workspaces where id='${targetWs}')`) || 'Default' })

    // ── Favorites, by the same function as the chat menu.
    r = await tool('app_favorite_chat', { chatId: target, favorite: true })
    say('app_favorite_chat', r)
    expect(q(`select favorite > 0 from chats where id='${target}'`)).toBe('1')
    r = await tool('app_favorite_chat', { chatId: target, favorite: false })
    expect(q(`select favorite from chats where id='${target}'`)).toBe('0')

    // ── Archive: not itself; archived, listed, shown, brought back.
    r = await tool('app_archive_chat', { chatIds: [caller] })
    say('app_archive_chat (itself)', r)
    expect(r.isError).toBe(true)
    // A Conductor's Main or agent is not a sidebar chat: refused, as the window offers nothing for it.
    const otherMain = q(`select conductorChatId from workspaces where conductorChatId is not null and id != '${wsId}' limit 1`)
    const anAgent = q(`select id from chats where conductorParentId is not null and conductorParentId != '${caller}' limit 1`)
    for (const id of [otherMain, anAgent].filter(Boolean)) {
      for (const [name, args] of [
        ['app_archive_chat', { chatIds: [id] }],
        ['app_move_chat', { chatId: id, project: 'Chats' }],
        ['app_duplicate_chat', { chatId: id }]
      ] as const) {
        r = await tool(name, args)
        say(`${name} (Conductor chat)`, r)
        expect(r.isError, `${name} ${id}`).toBe(true)
        expect(r.text).toMatch(/Conductor/)
      }
    }
    r = await tool('app_archive_chat', { chatIds: [target] })
    say('app_archive_chat', r)
    expect(r.text).toContain('Archived 1')
    expect((await page.evaluate(() => window.cove.chatArchivedList())).map((c) => c.id)).toContain(target)
    r = await tool('app_archived')
    say('app_archived', r)
    expect(r.text).toContain(target)
    r = await tool('app_open_view', { view: 'archived' })
    say('app_open_view archived', r)
    await expect(page.locator('[data-testid=archived-view]')).toBeVisible({ timeout: 10_000 })
    await shoot(page, '02-archived-view')
    r = await tool('app_archive_chat', { chatIds: [target], archived: false })
    say('app_archive_chat (back)', r)
    expect((await page.evaluate(() => window.cove.chatArchivedList())).map((c) => c.id)).not.toContain(target)

    // ── Duplicate, then move the copy to Chats and back to its project.
    r = await tool('app_duplicate_chat', { chatId: target })
    say('app_duplicate_chat', r)
    const copy = /the copy is (\S+)\./.exec(r.text)?.[1]
    expect(copy, r.text).toBeTruthy()
    expect(q(`select workspaceId from chats where id='${copy}'`)).toBe(targetWs)
    r = await tool('app_move_chat', { chatId: copy, project: 'Chats' })
    say('app_move_chat Chats', r)
    expect(r.isError, r.text).toBe(false)
    expect(q(`select workspaceId from chats where id='${copy}'`)).not.toBe(targetWs)
    r = await tool('app_move_chat', { chatId: copy, project: targetProject })
    say('app_move_chat back', r)
    expect(q(`select workspaceId from chats where id='${copy}'`)).toBe(targetWs)
    r = await tool('app_move_chat', { chatId: caller, project: 'Chats' })
    expect(r.isError).toBe(true)
    // The copy is test data of this run: gone again (the existing app_delete_chat, with a yes).
    r = await answered(true, tool('app_delete_chat', { chatId: copy }))
    expect(q(`select count(*) from chats where id='${copy}'`)).toBe('0')

    // ── Archive a project and bring it back (one with no agent working in the copy).
    const quietProject = q(
      `select name from workspaces w where kind != 'browser' and w.id != '__desktop_chat__' and archivedAt is null and id != '${wsId}' and id != '${targetWs}'
       and (select count(*) from workspaces x where x.name = w.name) = 1 order by name limit 1`
    )
    r = await tool('app_archive_project', { project: quietProject })
    say(`app_archive_project ${quietProject}`, r)
    expect(r.isError, r.text).toBe(false)
    expect((await page.evaluate(() => window.cove.projectArchivedList())).map((p) => p.name)).toContain(quietProject)
    r = await tool('app_archive_project', { project: quietProject, archived: false })
    say('app_archive_project (back)', r)
    expect((await page.evaluate(() => window.cove.projectArchivedList())).map((p) => p.name)).not.toContain(quietProject)
    expect((await tool('app_archive_project', { project: PROJECT })).isError).toBe(true)

    // ── Board items: a no keeps it, a yes removes it (one this run adds).
    await tool('app_board_add', { project: targetProject, title: 'Tool test card, safe to delete' })
    const card = (await page.evaluate((w) => window.cove.boardList(w), targetWs)).find((c) => c.title === 'Tool test card, safe to delete')!
    r = await answered(false, tool('app_board_remove', { ids: [card.id] }))
    say('app_board_remove (no)', r)
    expect(q(`select count(*) from cards where id='${card.id}'`)).toBe('1')
    r = await answered(true, tool('app_board_remove', { ids: [card.id] }))
    say('app_board_remove (yes)', r)
    expect(q(`select count(*) from cards where id='${card.id}'`)).toBe('0')

    // ── Contacts: a no keeps the person's real contacts untouched.
    const someone = q(`select id from contacts limit 1`)
    if (someone) {
      r = await answered(false, tool('contacts_remove', { ids: [someone] }))
      say('contacts_remove (no)', r)
      expect(r.text).toContain('did not allow')
      expect(q(`select count(*) from contacts where id='${someone}'`)).toBe('1')
    }

    // ── Skills, about, settings.
    r = await tool('app_skills', {})
    say('app_skills', r)
    expect(r.isError).toBe(false)
    r = await tool('app_about')
    say('app_about', r)
    expect(r.text).toMatch(/^Superagent \d+\.\d+/)
    r = await tool('app_set_setting', { setting: 'computer use', value: 'on' })
    say('app_set_setting computer_use (sealed)', r)
    expect(r.isError).toBe(true)
    expect(r.text).toContain("person's setting alone")
    for (const s of ['auto_allow', 'logins', 'phone', 'accounts', 'connections', 'self_answer'])
      expect((await tool('app_set_setting', { setting: s, value: 'on' })).isError).toBe(true)
    r = await tool('app_set_setting', { setting: 'theme', value: 'dark' })
    say('app_set_setting theme dark', r)
    await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('dark')
    expect(await page.evaluate(() => localStorage.getItem('cove.theme'))).toBe('dark')
    r = await tool('app_set_setting', { setting: 'theme', value: 'light' })
    await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('light')
    r = await tool('app_set_setting', { setting: 'spoken_replies', value: 'off' })
    say('app_set_setting spoken_replies off', r)
    expect(q(`select value from kv where key='dot.muted'`) || '1').toBe('1')
    r = await tool('app_set_setting', { setting: 'disk_auto_clean', value: 'off' })
    expect(q(`select value from kv where key='disk.autoClean'`)).toBe('0')
    await tool('app_set_setting', { setting: 'disk_auto_clean', value: 'on' })

    // ── Batch 2: projects of another workspace are found and opened (the workspace switches).
    const otherSpace = q(`select name from spaces where id != (select value from kv where key='space.active') limit 1`) || 'WePush'
    const inOther = q(
      `select w.name from workspaces w join spaces s on s.id = w.spaceId where s.name='${otherSpace}' and w.kind != 'browser'
       and (select count(*) from workspaces x where x.name = w.name) = 1 and w.archivedAt is null order by w.name limit 1`
    )
    const activeSpace = async (): Promise<string> => (await page.evaluate(() => window.cove.spacesList())).active
    const before = await activeSpace()
    r = await tool('app_open_project', { name: inOther })
    say(`app_open_project ${inOther} (another workspace)`, r)
    expect(r.isError, r.text).toBe(false)
    await expect.poll(activeSpace).not.toBe(before)
    await tool('app_workspace', { action: 'switch', workspace: 'Default' })
    await expect.poll(activeSpace).toBe(before)

    // ── Groups: create, list, rename, colour, file a project, collapse, move, delete (asked).
    r = await tool('app_group', { action: 'create', name: 'Tool group' })
    say('app_group create', r)
    r = await tool('app_group', { action: 'rename', group: 'Tool group', name: 'Tool group 2' })
    r = await tool('app_group', { action: 'color', group: 'Tool group 2', color: '#ff0066' })
    say('app_group color', r)
    r = await tool('app_group', { action: 'file', project: targetProject, group: 'Tool group 2' })
    say('app_group file', r)
    expect(r.isError, r.text).toBe(false)
    let tree = await page.evaluate(() => window.cove.storeTree())
    const grp = tree.find((g) => g.name === 'Tool group 2')
    expect(grp?.color).toBe('#ff0066')
    expect(grp?.workspaces.map((w) => w.id)).toContain(targetWs)
    expect(tree[0].name).toBe('Tool group 2')
    r = await tool('app_group', { action: 'collapse', group: 'Tool group 2' })
    expect((await page.evaluate(() => window.cove.storeTree())).find((g) => g.name === 'Tool group 2')?.collapsed).toBe(1)
    r = await tool('app_group', { action: 'list' })
    say('app_group list', r)
    expect(r.text).toContain('Tool group 2')
    await shoot(page, '05-group-made')
    r = await answered(false, tool('app_group', { action: 'delete', group: 'Tool group 2' }))
    expect(r.text).toContain('did not allow')
    r = await answered(true, tool('app_group', { action: 'delete', group: 'Tool group 2' }))
    say('app_group delete (yes)', r)
    tree = await page.evaluate(() => window.cove.storeTree())
    expect(tree.find((g) => g.name === 'Tool group 2')).toBeUndefined()
    expect(tree.flatMap((g) => g.workspaces).map((w) => w.id)).toContain(targetWs)

    // ── Add a folder as a project (asked; the disk and the home folder are refused), then remove it (asked).
    // Under the home folder (a project is never in the system temp folder, which the tool refuses).
    const folder = join(homedir(), '.superagent-tool-project-test')
    mkdirSync(folder, { recursive: true })
    expect((await tool('app_add_project', { path: tmp })).isError).toBe(true)
    expect((await tool('app_add_project', { path: '/' })).isError).toBe(true)
    expect((await tool('app_add_project', { path: 'relative/dir' })).isError).toBe(true)
    expect((await tool('app_add_project', { path: join(tmp, 'nope') })).isError).toBe(true)
    r = await answered(false, tool('app_add_project', { path: folder, name: 'Tool project' }))
    say('app_add_project (no)', r)
    expect(q(`select count(*) from workspaces where path='${folder}'`)).toBe('0')
    r = await answered(true, tool('app_add_project', { path: folder, name: 'Tool project' }))
    say('app_add_project (yes)', r)
    expect(q(`select count(*) from workspaces where path='${folder}'`)).toBe('1')
    const newWs = q(`select id from workspaces where path='${folder}'`)
    await tool('app_board_add', { project: 'Tool project', title: 'goes with the project' })
    expect(q(`select count(*) from cards where workspaceId='${newWs}'`)).toBe('1')
    expect((await tool('app_delete_project', { project: PROJECT })).isError).toBe(true)
    r = await answered(false, tool('app_delete_project', { project: 'Tool project' }))
    say('app_delete_project (no)', r)
    expect(q(`select count(*) from workspaces where id='${newWs}'`)).toBe('1')
    r = await answered(true, tool('app_delete_project', { project: 'Tool project' }))
    say('app_delete_project (yes)', r)
    expect(q(`select count(*) from workspaces where id='${newWs}'`)).toBe('0')
    expect(existsSync(folder)).toBe(true)
    // The person's real projects are all still there.
    expect(q(`select count(*) from workspaces`)).toBe(realProjects)

    // ── A routine is edited in place, then deleted again (its own, made here).
    r = await tool('create_routine', { prompt: 'tool test routine', intervalMinutes: 120 })
    say('create_routine', r)
    const routine = q(`select id from routines where prompt='tool test routine'`)
    expect(routine).toBeTruthy()
    r = await tool('app_routine_edit', { id: routine, prompt: 'tool test routine, edited', intervalMinutes: 180 })
    say('app_routine_edit', r)
    expect(q(`select intervalMs from routines where id='${routine}'`)).toBe(String(180 * 60_000))
    expect(q(`select prompt from routines where id='${routine}'`)).toBe('tool test routine, edited')
    expect((await tool('app_routine_edit', { id: routine })).isError).toBe(true)
    expect((await tool('app_routine_edit', { id: 'nope', prompt: 'x' })).isError).toBe(true)
    r = await tool('delete_routine', { id: routine })
    expect(q(`select count(*) from routines where id='${routine}'`)).toBe('0')

    // ── Split view and unread marks go through the window's own handlers.
    r = await tool('app_split', { chatId: target })
    say('app_split', r)
    expect(r.isError).toBe(false)
    await page.waitForTimeout(1200)
    await shoot(page, '06-split')
    r = await tool('app_mark_chat', { chatId: target, unread: true })
    say('app_mark_chat', r)
    expect(r.isError).toBe(false)
    expect((await tool('app_mark_chat', { chatId: 'nope', unread: true })).isError).toBe(true)

    // ── More settings.
    r = await tool('app_set_setting', { setting: 'accent', value: 'pink' })
    say('app_set_setting accent', r)
    await expect.poll(() => page.evaluate(() => localStorage.getItem('cove.accent'))).toBe('pink')
    await tool('app_set_setting', { setting: 'accent', value: 'default' })
    expect((await tool('app_set_setting', { setting: 'accent', value: 'chartreuse' })).isError).toBe(true)
    r = await tool('app_set_setting', { setting: 'links_open_in', value: 'system' })
    await expect.poll(() => page.evaluate(() => localStorage.getItem('cove.linkTarget'))).toBe('system')
    expect(q(`select value from kv where key='cove.linkTarget'`)).toBe('system')
    await tool('app_set_setting', { setting: 'links_open_in', value: 'superagent' })
    r = await tool('app_set_setting', { setting: 'keep_clis_updated', value: 'off' })
    await expect.poll(() => page.evaluate(() => localStorage.getItem('cove.cliAutoUpdate'))).toBe('0')
    await tool('app_set_setting', { setting: 'keep_clis_updated', value: 'on' })
    for (const s of ['agent_browser', 'lid_awake', 'beta_updates']) {
      r = await tool('app_set_setting', { setting: s, value: 'on' })
      expect(r.isError, s).toBe(true)
      expect(r.text).toContain("person's setting alone")
    }
    // Clean now is listed but NOT run here: on a copy it would still sweep this Mac's real build folders.
    expect(listed).toContain('"app_clean_disk"')

    // ── The new screens.
    r = await tool('app_open_view', { view: 'today' })
    await expect(page.locator('[data-testid=today-needs-you], .today-sec').first()).toBeVisible({ timeout: 10_000 })
    await shoot(page, '03-today')
    r = await tool('app_open_view', { view: 'settings', section: 'about' })
    say('app_open_view settings about', r)
    await expect(page.locator('.settings-nav-item.on')).toHaveText(/About/, { timeout: 10_000 })
    await shoot(page, '04-settings-about')
  } finally {
    if (OUT) writeFileSync(join(OUT, 'tool-answers.md'), log.join('\n'))
    await app.close().catch(() => undefined)
    rmSync(tmp, { recursive: true, force: true })
    rmSync(join(homedir(), '.superagent-tool-project-test'), { recursive: true, force: true })
  }
})
