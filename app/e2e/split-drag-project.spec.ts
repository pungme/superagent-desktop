import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 2026-12-15, "drag and drop project into a split screen doesnt work anymore?". A project row
 * carried out of the sidebar onto the window opens that project's chat in a second window:
 * a project of the workspace on screen; one with no conversation yet, after switching workspace and
 * back (its folder chat is made where it lands); and over a loose chat open in Chats (where ⌘-click
 * worked but a drag found no drop target).
 */
const desks = (w: Page): Locator =>
  w.locator('.workspace-host.in-split > .workspace-view.in-tile:visible')
const projectRow = (w: Page, name: string): Locator =>
  w.locator('.sidebar .sidebar-item', { hasText: name }).first()

async function dragOut(w: Page, row: Locator): Promise<void> {
  const from = (await row.boundingBox())!
  const target = (await w.locator('main.content, .content').first().boundingBox())!
  await w.mouse.move(from.x + 40, from.y + from.height / 2)
  await w.mouse.down()
  await w.mouse.move(from.x + 70, from.y + from.height / 2, { steps: 4 })
  await w.mouse.move(target.x + target.width * 0.9, target.y + target.height / 2, { steps: 12 })
  await expect(w.locator('.split-ghost.new')).toBeVisible()
  await w.mouse.up()
}

type Store = {
  getState: () => {
    split: { tiles: { chat: string; ws: string }[] } | null
    closeTile: (i: number) => void
    setOverlay: (o: string) => void
    selectChat: (ws: string, chat: string) => void
    chats: Record<string, { id: string }[]>
  }
}
/** The windows of the split: project and chat, and whether that chat is one of the project's. */
const tiles = (w: Page): Promise<{ ws: string; chat: string; known: boolean }[]> =>
  w.evaluate(() => {
    const s = (window as unknown as { __store: Store }).__store.getState()
    return (s.split?.tiles ?? []).map((t) => ({
      ...t,
      known: !!t.chat && (s.chats[t.ws] ?? []).some((c) => c.id === t.chat)
    }))
  })
const tileProjects = async (w: Page): Promise<string[]> => (await tiles(w)).map((t) => t.ws).sort()
const leaveSplit = (w: Page): Promise<void> =>
  w.evaluate(() => {
    const s = (window as unknown as { __store: Store }).__store.getState()
    for (let i = (s.split?.tiles.length ?? 0) - 1; i > 0; i--) s.closeTile(i)
  })

test('drag a project from the sidebar into split view, before and after a workspace switch', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-split-proj-'))
  const projA = mkdtempSync(join(tmpdir(), 'cove-split-pa-'))
  const projB = mkdtempSync(join(tmpdir(), 'cove-split-pb-'))
  const projC = mkdtempSync(join(tmpdir(), 'cove-split-pc-'))
  for (const p of [projA, projB, projC]) writeFileSync(join(p, 'README.md'), '# e2e\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: projA, NODE_ENV: 'production' }
  })
  try {
    const w = await app.firstWindow()
    await w.setViewportSize({ width: 1440, height: 900 })
    await w.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await w.reload()
    await w.waitForSelector('.sidebar', { timeout: 20_000 })
    const ids = await w.evaluate(
      async ({ projB, projC }) => {
        const tree = await window.cove.storeTree()
        const groupId = tree[0].id
        const a = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!.id
        const b = (await window.cove.createWorkspace(groupId, 'portal', projB)).workspaceId
        const c = (await window.cove.createWorkspace(groupId, 'api', projC)).workspaceId
        // portal has its folder chat; api has none yet (a project just added).
        for (const ws of [a, b]) await window.cove.chatCreate(ws)
        const home = (await window.cove.desktopChatHome!())!.workspaceId
        const loose = await window.cove.chatCreate(home)
        await window.cove.chatUpdate(loose, { title: 'Loose chat' })
        const other = await window.cove.spacesCreate('Hobby', false)
        return {
          a,
          b,
          c,
          chatHome: home,
          loose,
          home: (await window.cove.spacesList()).active,
          hobby: other.id
        }
      },
      { projB, projC }
    )
    await w.reload()
    await w.waitForSelector('.sidebar', { timeout: 20_000 })
    await projectRow(w, 'e2e-project').click()
    await expect(w.locator('.workspace-view:visible').first()).toBeVisible()

    // 1. A project of the workspace on screen.
    await dragOut(w, projectRow(w, 'portal'))
    await expect(desks(w)).toHaveCount(2)
    expect(await tileProjects(w)).toEqual([ids.a, ids.b].sort())

    // The second window shows that project's chat.
    const t1 = (await tiles(w)).find((t) => t.ws === ids.b)!
    expect(t1.known).toBe(true)
    await expect(w.locator(`.workspace-view[data-desk="${t1.chat}"]`)).toBeVisible()

    // 2. Leave the split, switch to the other workspace and back, drag a project with no chat yet.
    await leaveSplit(w)
    await expect(desks(w)).toHaveCount(0)
    // What the switcher's menu calls; the sidebar follows main's change events.
    await w.evaluate((id) => window.cove.spacesSwitch(id), ids.hobby)
    await expect(projectRow(w, 'api')).toHaveCount(0)
    await w.evaluate((id) => window.cove.spacesSwitch(id), ids.home)
    await expect(projectRow(w, 'api')).toBeVisible()
    await dragOut(w, projectRow(w, 'api'))
    await expect(desks(w)).toHaveCount(2)
    expect(await tileProjects(w)).toEqual([ids.a, ids.c].sort())
    const t2 = (await tiles(w)).find((t) => t.ws === ids.c)!
    expect(t2.known).toBe(true)
    await expect(w.locator(`.workspace-view[data-desk="${t2.chat}"]`)).toBeVisible()
    // Its folder chat, made once: dragging it again makes no second one.
    expect(await w.evaluate((c) => window.cove.chatList(c).then((l) => l.length), ids.c)).toBe(1)

    // 3. A loose chat open in Chats: carry a project out over it.
    await leaveSplit(w)
    await w.evaluate(
      ({ home, loose }) => {
        const s = (window as unknown as { __store: Store }).__store.getState()
        s.setOverlay('chats')
        s.selectChat(home, loose)
      },
      { home: ids.chatHome, loose: ids.loose }
    )
    await expect(w.locator(`.workspace-view[data-desk="${ids.loose}"]`)).toBeVisible()
    await dragOut(w, projectRow(w, 'portal'))
    await expect(desks(w)).toHaveCount(2)
    expect(await tileProjects(w)).toEqual([ids.chatHome, ids.b].sort())
    await expect(w.locator(`.workspace-view[data-desk="${ids.loose}"]`)).toBeVisible()
    await expect(w.locator(`.workspace-view[data-desk="${t1.chat}"]`)).toBeVisible()
    if (process.env.SPLITDRAG_SHOTS) {
      for (const theme of ['light', 'dark']) {
        await w.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await w.waitForTimeout(300)
        await w.screenshot({
          path: join(process.env.SPLITDRAG_SHOTS, `chats-plus-project-${theme}.png`)
        })
      }
    }
  } finally {
    await app.close().catch(() => {})
    for (const d of [data, projA, projB, projC]) rmSync(d, { recursive: true, force: true })
  }
})
