import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Two chats in one copy of a project: deleting one leaves the other's unsaved file where it is, and every
 * question says what really happens (main/folder-use.ts). A made-up project, a made-up claude, an empty
 * database. SHARED_SHOTS=<dir>: pictures of the Conductor's delete dialog, light and dark.
 */
const OUT = process.env.SHARED_SHOTS
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setTimeout(() => process.exit(0), 120_000)
`

test('deleting one of two chats in a folder keeps the folder and the other one’s unsaved work', async () => {
  test.setTimeout(120_000)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cove-shared-')))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(root, d))
  for (const d of [data, proj, home]) mkdirSync(d)
  const claude = join(root, 'claude')
  writeFileSync(claude, FAKE)
  chmodSync(claude, 0o755)
  const git = (...a: string[]): string =>
    execFileSync('git', ['-C', proj, ...a], { encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(proj, 'README.md'), '# made up\n')
  writeFileSync(join(proj, '.gitignore'), '.worktrees/\n.superagent/\n')
  git('add', '.')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init')
  const copy = (name: string): { at: string; file: string } => {
    const at = join(proj, '.worktrees', name)
    git('worktree', 'add', '-q', '-b', name, at)
    const file = join(at, 'unsaved.txt')
    writeFileSync(file, 'only here\n')
    return { at, file }
  }
  const [byRow, byMenu, byBranch, byAgent, byUnsure, byBroken] = [
    'row',
    'menu',
    'branch',
    'agent',
    'unsure',
    'broken'
  ].map(copy)
  const loop = join(root, 'loop')
  symlinkSync(loop, loop)
  const safe = (c: { file: string }): void =>
    expect(readFileSync(c.file, 'utf8')).toBe('only here\n')

  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      HOME: home,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: claude,
      COVE_E2E_CLEANUP: '1',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const m = await page.evaluate(
      async (at) => {
        localStorage.setItem('cove.onboarded', '1')
        const tree = await window.cove.storeTree()
        const ws = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!.id
        const chat = async (title: string, cwd: string): Promise<string> => {
          const id = await window.cove.chatCreate(ws, cwd)
          await window.cove.chatUpdate(id, { title })
          return id
        }
        const ids = {
          ws,
          going: await chat('Fix the login page', at.byRow),
          staying: await chat('Write the changelog', at.byRow),
          menu: await chat('Tidy the footer', at.byMenu),
          archived: await chat('Old notes', at.byBranch),
          agent: await chat('Check the invoices', at.byAgent),
          unsure: await chat('Sort the photos', at.byUnsure),
          broken: await chat('Rename the buttons', at.byBroken)
        }
        await chat('Update the prices', `${at.byMenu}/`)
        await chat('Invoice wording', at.byAgent)
        await window.cove.chatArchive([ids.archived], true)
        await window.cove.conductorEnable(ws, [ids.agent, ids.unsure])
        return ids
      },
      { byRow: byRow.at, byMenu: byMenu.at, byBranch: byBranch.at, byAgent: byAgent.at, byUnsure: byUnsure.at, byBroken: byBroken.at }
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    const has = (id: string): Promise<boolean> =>
      page.evaluate(
        async ([ws, c]) => (await window.cove.chatList(ws)).some((x) => x.id === c),
        [m.ws, id]
      )
    /** Every question and notice of the window, answered with yes. */
    await page.evaluate(() => {
      const w = window as unknown as { said: string[] }
      w.said = []
      window.confirm = (t) => w.said.push(String(t)) > 0
      window.alert = (t) => void w.said.push(String(t))
    })
    const said = (): Promise<string[]> =>
      page.evaluate(() => (window as unknown as { said: string[] }).said)
    const send = (channel: string, payload: object): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [c, p]) =>
          BrowserWindow.getAllWindows()[0].webContents.send(c as string, p),
        [channel, payload] as const
      )

    // Delete, as the chat's menu sends it. Not the question about its changes: they stay.
    await send('chat:delete', { chatId: m.going, workspaceId: m.ws })
    await expect.poll(() => has(m.going)).toBe(false)
    expect(await said()).toEqual([
      'Delete "Fix the login page"?\n\nThe conversation cannot be brought back. Its folder stays, with everything in it: “Write the changelog” works there too.'
    ])
    safe(byRow)
    expect(git('branch', '--list', 'row')).toContain('row')

    // Throw away changes…: the Mac's own dialog.
    await app.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { shown: unknown[] }
      g.shown = []
      dialog.showMessageBox = (async (...a: unknown[]) => {
        g.shown.push(a[a.length - 1])
        return { response: 0, checkboxChecked: false }
      }) as never
    })
    await page.evaluate(
      ([ws, id]) => window.cove.chatThrowRequest({ chatId: id, workspaceId: ws }),
      [m.ws, m.menu]
    )
    await expect.poll(() => has(m.menu)).toBe(false)
    const shown = await app.evaluate(() => (globalThis as unknown as { shown: object[] }).shown)
    expect(shown).toMatchObject([
      {
        buttons: ['Delete chat', 'Cancel'],
        message: "This chat's changes can't be thrown away. Delete the chat only?",
        detail: expect.stringContaining('“Update the prices” works there too')
      }
    ])
    safe(byMenu)
    expect(await said()).toHaveLength(1)

    // Delete branch… on a row without a chat, while an archived one works there: no question, a reason.
    await send('worktree:menu-action', {
      action: 'delete',
      projectPath: proj,
      wtPath: byBranch.at,
      branch: 'branch',
      base: 'main'
    })
    await expect.poll(async () => (await said()).length).toBe(2)
    expect((await said())[1]).toMatch(/^"branch" was not removed\.[^]*“Old notes” works there too\.$/)
    safe(byBranch)

    const shots = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT, `${name}-${theme}.png`) })
      }
    }

    // An agent of a Conductor: its delete dialog.
    await page.evaluate(
      async ([ws, id]) => {
        await window.cove.conductorDeleteOne(ws, id)
      },
      [m.ws, m.agent]
    )
    const card = page.getByTestId('bulk-confirm')
    await expect(card).toBeVisible()
    await expect(page.getByTestId('bulk-checking')).toBeHidden({ timeout: 20_000 })
    await expect(card).toContainText(/another chat still uses its folder, so it stays/)
    await expect(card).toContainText('Its chat goes. No folder is removed.')
    await shots('delete-dialog')
    await page.getByTestId('bulk-delete').click()
    await expect.poll(() => has(m.agent), { timeout: 20_000 }).toBe(false)
    safe(byAgent)

    // The last chat in a folder still takes it along, asked first.
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as never
    })
    await send('chat:delete', { chatId: m.staying, workspaceId: m.ws })
    await expect.poll(() => has(m.staying)).toBe(false)
    expect(existsSync(byRow.at)).toBe(false)

    // A folder git cannot read (its index is broken) is not clean: the question says that it stays, and it does.
    writeFileSync(join(proj, '.git', 'worktrees', 'broken', 'index'), 'garbage')
    await send('chat:delete', { chatId: m.broken, workspaceId: m.ws })
    await expect.poll(() => has(m.broken)).toBe(false)
    expect((await said()).at(-1)).toBe(
      'Delete "Rename the buttons"?\n\nThe conversation cannot be brought back. Its folder could not be read, so the folder and its branch stay as they are.'
    )
    safe(byBroken)
    expect(git('branch', '--list', 'broken')).toContain('broken')

    // A chat whose folder cannot be read: nobody knows who works where, so the folder stays, and the dialog says so.
    await page.evaluate(
      async ([ws, id, at]) => {
        await window.cove.chatCreate(ws, at)
        await window.cove.conductorDeleteOne(ws, id)
      },
      [m.ws, m.unsure, loop]
    )
    await expect(card).toContainText('Its chat goes. No folder is removed.', { timeout: 20_000 })
    await expect(card).toContainText(
      "Only the chat goes; its folder stays: the Mac couldn't tell whether another chat works there."
    )
    await shots('delete-dialog-cannot-tell')
    await page.getByTestId('bulk-delete').click()
    await expect.poll(() => has(m.unsure), { timeout: 20_000 }).toBe(false)
    safe(byUnsure)
  } finally {
    await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
})
