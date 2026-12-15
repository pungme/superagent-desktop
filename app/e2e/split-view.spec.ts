import {
  test,
  expect,
  _electron as electron,
  type Page,
  type ElectronApplication
} from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Split view, end to end, the way a person uses it: ⌘-click a chat to open it
 * beside, move between windows with the keys, leave the split by opening any
 * other chat and come back to it from the Splits row, two chats of one project
 * side by side, four at most, ⌘W, and the split surviving a restart. And the
 * one thing that must never happen: a chat remounting (its agent would stop)
 * because it moved on screen.
 */

const shots = process.env.SHOT ? (name: string): string => `/tmp/sa-split-${name}.png` : null

async function launch(
  data: string,
  proj: string
): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  const window = await app.firstWindow()
  await window.setViewportSize({ width: 1440, height: 900 })
  return { app, window }
}

type Store = {
  getState: () => Record<string, (...args: unknown[]) => unknown> & {
    split: { tiles: { chat: string; ws: string }[] }
  }
}
const desks = (w: Page): Locator =>
  w.locator('.workspace-host.in-split > .workspace-view.in-tile:visible')
const desk = (w: Page, chatId: string): Locator =>
  w.locator(`.workspace-view[data-desk="${chatId}"]`)
const focused = (w: Page): Locator => w.locator('.workspace-view.tile-focused')
const row = (w: Page, chatId: string): Locator =>
  w.locator(`.sidebar [data-chat-id="${chatId}"], .sidebar [data-root-chat-id="${chatId}"]`).first()
/** Windows glide to their places (0.2s); read them once they are there. */
const settled = (w: Page): Promise<void> => w.waitForTimeout(350)

test('split view: open beside, move between windows, leave and come back, restart', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-split-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-split-a-'))
  const projB = mkdtempSync(join(tmpdir(), 'cove-split-b-'))
  const projC = mkdtempSync(join(tmpdir(), 'cove-split-c-'))
  for (const p of [proj, projB, projC]) writeFileSync(join(p, 'README.md'), '# e2e\n')
  let { app, window } = await launch(data, proj)
  try {
    await window.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    const ids = await window.evaluate(
      async ({ projB, projC }) => {
        const tree = await window.cove.storeTree()
        const groupId = tree[0].id
        const a = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
        const b = (await window.cove.createWorkspace(groupId, 'portal', projB)).workspaceId
        const c = (await window.cove.createWorkspace(groupId, 'api', projC)).workspaceId
        const make = async (ws: string, title: string, said: string): Promise<string> => {
          const id = await window.cove.chatCreate(ws)
          await window.cove.chatUpdate(id, { title })
          window.cove.chatSave(
            id,
            JSON.stringify([
              { kind: 'msg', msg: { id: `u-${id}`, role: 'user', text: said } },
              { kind: 'msg', msg: { id: `a-${id}`, role: 'assistant', text: `Reply in ${title}.` } }
            ])
          )
          return id
        }
        return {
          a,
          b,
          c,
          a1: await make(a, 'Fix the header', 'The header collapses'),
          a2: await make(a, 'Pricing copy', 'Tighten pricing'),
          b1: await make(b, 'Onboarding copy', 'Plain words'),
          c1: await make(c, 'Rerun e2e', 'Rerun the suite'),
          c2: await make(c, 'Login flow', 'Check login')
        }
      },
      { projB, projC }
    )
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    // Start on chat a1, alone.
    await window.evaluate(({ a, a1 }) => {
      const st = (window as unknown as { __store: Store }).__store.getState()
      st.setActive(a)
      st.selectChat(a, a1)
    }, ids)
    await expect(desk(window, ids.a1).locator('.easy-assistant').first()).toContainText('Reply in')
    await expect(desks(window)).toHaveCount(0)

    // A draft in a1's composer: if a1 ever remounts, it is gone.
    const composerA1 = desk(window, ids.a1).locator('textarea').first()
    await composerA1.fill('a draft that must survive')

    // ⌘-click Onboarding copy in the sidebar: it opens beside, focused.
    await row(window, ids.b1).click({ modifiers: ['Meta'] })
    await expect(desks(window)).toHaveCount(2)
    await expect(focused(window)).toHaveAttribute('data-desk', ids.b1)
    await settled(window)
    const [r1, r2] = await Promise.all([
      desk(window, ids.a1).boundingBox(),
      desk(window, ids.b1).boundingBox()
    ])
    expect(r1!.x).toBeLessThan(r2!.x)
    expect(Math.abs(r1!.width - r2!.width)).toBeLessThan(4)
    expect(Math.abs(r1!.y - r2!.y)).toBeLessThan(2)
    await expect(desk(window, ids.a1).locator('.tile-num')).toHaveText('1')
    await expect(desk(window, ids.b1).locator('.tile-num')).toHaveText('2')
    await expect(composerA1).toHaveValue('a draft that must survive')
    // The sidebar has the split as one row.
    await expect(window.locator('.split-row')).toHaveCount(1)
    await expect(window.locator('.split-row')).toContainText('e2e-project · portal')
    await expect(window.locator('.split-row')).toHaveClass(/on/)
    if (shots) await window.screenshot({ path: shots('1-two') })

    // Keys: ⌘1, ⌃Tab, ⌘⌥→.
    await window.keyboard.press('Meta+1')
    await expect(focused(window)).toHaveAttribute('data-desk', ids.a1)
    await window.keyboard.press('Control+Tab')
    await expect(focused(window)).toHaveAttribute('data-desk', ids.b1)
    await window.keyboard.press('Meta+Alt+ArrowLeft')
    await expect(focused(window)).toHaveAttribute('data-desk', ids.a1)
    // ⌘⇧] and ⌘⇧[ go round the windows, as tabs do in a browser.
    await window.keyboard.press('Meta+Shift+BracketRight')
    await expect(focused(window)).toHaveAttribute('data-desk', ids.b1)
    await window.keyboard.press('Meta+Shift+BracketRight')
    await expect(focused(window)).toHaveAttribute('data-desk', ids.a1)
    await window.keyboard.press('Meta+Shift+BracketLeft')
    await expect(focused(window)).toHaveAttribute('data-desk', ids.b1)
    await window.keyboard.press('Meta+1')
    // Holding ⌘ lists the keys.
    await expect(window.locator('.split-keys')).toBeHidden()
    await window.keyboard.down('Meta')
    await expect(window.locator('.split-keys')).toBeVisible()
    await expect(window.locator('.split-keys')).toContainText('previous, next')
    if (shots) await window.screenshot({ path: shots('1b-keys') })
    await window.keyboard.up('Meta')
    await expect(window.locator('.split-keys')).toBeHidden()
    // A screenshot (⌘⇧4) swallows ⌘'s release: the numbers must not stay on.
    // The next pointer event, which says ⌘ is not held, puts them away.
    await window.keyboard.down('Meta')
    await expect(window.locator('.split-keys')).toBeVisible()
    await window.evaluate(() =>
      window.dispatchEvent(new PointerEvent('pointermove', { metaKey: false, bubbles: true }))
    )
    await expect(window.locator('.split-keys')).toBeHidden()
    await window.keyboard.up('Meta')
    // A click in a window focuses it.
    await desk(window, ids.b1).locator('.easy-assistant').first().click()
    await expect(focused(window)).toHaveAttribute('data-desk', ids.b1)

    // Two chats of ONE project side by side.
    await row(window, ids.a2).click({ modifiers: ['Meta'] })
    await expect(desks(window)).toHaveCount(3)
    await expect(desk(window, ids.a1)).toBeVisible()
    await expect(desk(window, ids.a2)).toBeVisible()
    await expect(desk(window, ids.a2).locator('.easy-assistant').first()).toContainText(
      'Reply in Pricing copy'
    )
    await expect(composerA1).toHaveValue('a draft that must survive')

    // Stack them, then side by side again.
    await focused(window).getByRole('button', { name: 'Stack the windows' }).click()
    await settled(window)
    const [s1, s2] = await Promise.all([
      desk(window, ids.a1).boundingBox(),
      desk(window, ids.b1).boundingBox()
    ])
    expect(s1!.y).toBeLessThan(s2!.y)
    expect(Math.abs(s1!.x - s2!.x)).toBeLessThan(2)
    await focused(window).getByRole('button', { name: 'Put the windows side by side' }).click()

    // Full size for a moment, and back.
    await window.keyboard.press('Meta+Shift+Enter')
    await expect(desks(window)).toHaveCount(1)
    await window.keyboard.press('Meta+Shift+Enter')
    await expect(desks(window)).toHaveCount(3)

    // Four, then five: two rows, the extra window on top (eight is the most).
    await row(window, ids.c1).click({ modifiers: ['Meta'] })
    await expect(desks(window)).toHaveCount(4)
    await settled(window)
    if (shots) await window.screenshot({ path: shots('2-four') })
    await row(window, ids.c2).click({ modifiers: ['Meta'] })
    await expect(desks(window)).toHaveCount(5)
    await settled(window)
    if (shots) await window.screenshot({ path: shots('2b-five') })

    // ⌘W (the menu's Close Tab) takes the focused window off screen.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((w) => !w.isDestroyed() && w.webContents.getURL().indexOf('#dot') < 0)
        ?.webContents.send('menu:close-tab')
    })
    await expect(desks(window)).toHaveCount(4)
    // The × on a window does the same.
    await focused(window).getByRole('button', { name: 'Take this window off screen' }).click()
    await expect(desks(window)).toHaveCount(3)

    // Opening any other chat leaves the split; the split waits in the sidebar.
    const kept = await window.evaluate(() =>
      (window as unknown as { __store: Store }).__store.getState().split.tiles.map((t) => t.chat)
    )
    await row(window, ids.c2).click()
    await expect(desks(window)).toHaveCount(0)
    await expect(desk(window, ids.c2)).toBeVisible()
    await expect(window.locator('.split-row')).toHaveCount(1)
    await expect(window.locator('.split-row')).not.toHaveClass(/on/)
    // …and the Splits row brings it back, as it was.
    await window.locator('.split-row').click()
    await expect(desks(window)).toHaveCount(3)
    for (const id of kept) await expect(desk(window, id)).toBeVisible()
    await expect(composerA1).toHaveValue('a draft that must survive')

    // Name it: double-click the row, type, Enter. The name replaces the list.
    await window.locator('.split-row').dblclick()
    await window.getByLabel('Split name').fill('Launch week')
    await window.getByLabel('Split name').press('Enter')
    await expect(window.locator('.split-row-title')).toHaveText('Launch week')

    // The split comes back after a restart.
    await app.close()
    ;({ app, window } = await launch(data, proj))
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect(desks(window)).toHaveCount(3, { timeout: 15_000 })
    for (const id of kept) await expect(desk(window, id)).toBeVisible()
    await expect(window.locator('.split-row-title')).toHaveText('Launch week')

    // Separate: each chat on its own again, the row gone.
    await window.locator('.split-row').hover()
    await window.locator('.split-row-x').click()
    await expect(window.locator('.split-row')).toHaveCount(0)
    await expect(desks(window)).toHaveCount(0)
  } finally {
    await app.close().catch(() => {})
    for (const dir of [data, proj, projB, projC]) rmSync(dir, { recursive: true, force: true })
  }
})

test('split view: drag a chat from the sidebar onto the window, and a window by its handle', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-split-drag-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-split-dragp-'))
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  const { app, window } = await launch(data, proj)
  try {
    await window.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    const ids = await window.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const a = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const one = await window.cove.chatCreate(a)
      const two = await window.cove.chatCreate(a)
      await window.cove.chatUpdate(one, { title: 'First chat' })
      await window.cove.chatUpdate(two, { title: 'Second chat' })
      return { a, one, two }
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.evaluate(({ a, one }) => {
      const st = (window as unknown as { __store: Store }).__store.getState()
      st.setActive(a)
      st.selectChat(a, one)
    }, ids)
    await expect(desk(window, ids.one)).toBeVisible()

    // Drag "Second chat" out of the sidebar onto the right half of the window.
    const from = await row(window, ids.two).boundingBox()
    const canvas = await desk(window, ids.one).boundingBox()
    await window.mouse.move(from!.x + 30, from!.y + from!.height / 2)
    await window.mouse.down()
    await window.mouse.move(from!.x + 60, from!.y + from!.height / 2, { steps: 4 })
    const tx = canvas!.x + canvas!.width * 0.85
    const ty = canvas!.y + canvas!.height / 2
    await window.mouse.move(tx, ty, { steps: 12 })
    await expect(window.locator('.split-ghost.new')).toBeVisible()
    // The preview covers the whole window area, from just below the top strip.
    const drop = await window.locator('.split-drop').boundingBox()
    expect(Math.abs(drop!.y - canvas!.y)).toBeLessThan(2)
    // The sidebar's list stays where it was (it used to scroll away under the drag).
    await expect(row(window, ids.one)).toBeInViewport()
    await settled(window)
    if (shots) await window.screenshot({ path: shots('3-dragging') })
    await window.mouse.up()
    await expect(desks(window)).toHaveCount(2)
    await settled(window)
    const [l, r] = await Promise.all([
      desk(window, ids.one).boundingBox(),
      desk(window, ids.two).boundingBox()
    ])
    expect(l!.x).toBeLessThan(r!.x)

    // Carry the chat by its title to the right of window 2: the order swaps.
    const grip = await desk(window, ids.one).locator('.tile-name').boundingBox()
    const right = await desk(window, ids.two).boundingBox()
    await window.mouse.move(grip!.x + 4, grip!.y + 8)
    await window.mouse.down()
    await window.mouse.move(grip!.x + 40, grip!.y + 40, { steps: 4 })
    await window.mouse.move(right!.x + right!.width * 0.9, right!.y + right!.height / 2, {
      steps: 12
    })
    await window.mouse.up()
    await settled(window)
    const [l2, r2] = await Promise.all([
      desk(window, ids.two).boundingBox(),
      desk(window, ids.one).boundingBox()
    ])
    expect(l2!.x).toBeLessThan(r2!.x)

    // A drag released somewhere that is not a window (back over the sidebar)
    // ends cleanly: no preview left on screen, nothing changed.
    const grip2 = await desk(window, ids.two).locator('.tile-grip').boundingBox()
    await window.mouse.move(grip2!.x + 4, grip2!.y + 8)
    await window.mouse.down()
    await window.mouse.move(grip2!.x + 60, grip2!.y + 60, { steps: 4 })
    await expect(window.locator('.split-drop.on')).toHaveCount(1)
    await window.mouse.move(60, 400, { steps: 8 })
    await window.mouse.up()
    await expect(window.locator('.split-drop.on')).toHaveCount(0)
    await expect(window.locator('.split-pill')).toHaveCount(0)
    await expect(desks(window)).toHaveCount(2)

    // Drag the gap between them: the left window grows.
    await settled(window)
    const before = (await desk(window, ids.two).boundingBox())!.width
    const gap = await window.locator('.split-gap').first().boundingBox()
    await window.mouse.move(gap!.x + gap!.width / 2, gap!.y + gap!.height / 2)
    await window.mouse.down()
    await window.mouse.move(gap!.x + 160, gap!.y + gap!.height / 2, { steps: 8 })
    await window.mouse.up()
    await settled(window)
    expect((await desk(window, ids.two).boundingBox())!.width).toBeGreaterThan(before + 100)
  } finally {
    await app.close().catch(() => {})
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})

test('split view: a narrow window shows its browser as a mini, and big docks it', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-split-mini-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-split-minip-'))
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  const { app, window } = await launch(data, proj)
  try {
    await window.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    const ids = await window.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const a = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const one = await window.cove.chatCreate(a)
      const two = await window.cove.chatCreate(a)
      await window.cove.chatUpdate(one, { title: 'Web chat' })
      await window.cove.chatUpdate(two, { title: 'Other chat' })
      return { a, one, two }
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.evaluate(({ a, one, two }) => {
      const st = (window as unknown as { __store: Store }).__store.getState()
      st.setActive(a)
      st.selectChat(a, one)
      st.openBeside(a, two)
      st.focusTile(0)
    }, ids)
    await expect(desks(window)).toHaveCount(2)
    // Open the browser in window 1 (590px wide): it is a mini inside that window.
    await desk(window, ids.one)
      .locator('.workspace-toolbar')
      .getByTitle('Browser', { exact: true })
      .click()
    const miniPane = desk(window, ids.one).locator('.mini-pane')
    await expect(miniPane).toBeVisible()
    await expect(desk(window, ids.one).locator('.split-side.desk')).toHaveCount(0)
    const box = await miniPane.boundingBox()
    const win = await desk(window, ids.one).boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(win!.x + win!.width)
    expect(box!.x).toBeGreaterThanOrEqual(win!.x)
    // The page inside is the desktop layout scaled down, not squeezed: it lays
    // out about 1280px wide and is zoomed to the mini's width.
    writeFileSync(
      join(proj, 'wide.html'),
      '<title>wide</title><style>body{margin:0;font:32px sans-serif}.m{display:none;background:#c0392b;color:#fff;padding:24px}.d{background:#1f6feb;color:#fff;padding:24px}@media (max-width:800px){.m{display:block}.d{display:none}}</style><body><div class="m">MOBILE layout (hamburger)</div><div class="d">DESKTOP layout, nav, sidebar, content, footer</div></body>'
    )
    await window.evaluate(({ a, one, url }) => window.cove.browserNavigate(`${a}::${one}`, url), {
      ...ids,
      url: `file://${join(proj, 'wide.html')}`
    })
    await expect
      .poll(
        () =>
          app.evaluate(async ({ webContents }) => {
            const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('wide.html'))
            if (!wc) return null
            const inner = await wc.executeJavaScript('innerWidth')
            return { inner, zoom: wc.getZoomFactor() }
          }),
        { timeout: 10_000 }
      )
      .toMatchObject({ inner: expect.any(Number) })
    const page = await app.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('wide.html'))!
      return {
        inner: (await wc.executeJavaScript('innerWidth')) as number,
        zoom: wc.getZoomFactor()
      }
    })
    expect(page.inner).toBeGreaterThan(1100)
    expect(page.zoom).toBeLessThan(0.4)
    await settled(window)
    if (shots) await window.screenshot({ path: shots('4-mini') })
    // Light and dark: the layout width does not depend on the theme.
    for (const scheme of ['dark', 'light'] as const) {
      await window.emulateMedia({ colorScheme: scheme })
      await settled(window)
      if (shots) {
        // A native view is not in the window's picture: draw the page by CDP and lay it over the mini.
        const b64 = await app.evaluate(async ({ webContents }) => {
          const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('wide.html'))!
          wc.debugger.attach('1.3')
          const r = (await wc.debugger.sendCommand('Page.captureScreenshot', {
            format: 'png'
          })) as { data: string }
          wc.debugger.detach()
          return r.data
        })
        writeFileSync(shots(`4-mini-${scheme}-page`), Buffer.from(b64, 'base64'))
        writeFileSync(
          shots(`4-mini-${scheme}-box`).replace('.png', '.json'),
          JSON.stringify(await miniPane.boundingBox())
        )
        await window.screenshot({ path: shots(`4-mini-${scheme}`) })
      }
    }
    // The mini keeps up while the window resizes: still ~1280px laid out, the zoom follows its width.
    const layout = (): Promise<{ inner: number; zoom: number }> =>
      app.evaluate(async ({ webContents }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('wide.html'))!
        return {
          inner: (await wc.executeJavaScript('innerWidth')) as number,
          zoom: wc.getZoomFactor()
        }
      })
    const zoomBefore = page.zoom
    await miniPane.getByRole('button', { name: 'Make it small' }).click()
    await desk(window, ids.one).locator('.mini-chip').click()
    for (const dx of [-120, 120]) {
      await window.setViewportSize({ width: 1440 + dx, height: 900 })
      await settled(window)
      const now = await layout()
      expect(now.inner).toBeGreaterThan(1100)
      expect(now.inner).toBeLessThan(1500)
      expect(now.zoom).toBeLessThan(1)
    }
    await window.setViewportSize({ width: 1440, height: 900 })
    await settled(window)
    expect(Math.abs((await layout()).zoom - zoomBefore)).toBeLessThan(0.05)
    // Small: a chip; the chip brings it back.
    await miniPane.getByRole('button', { name: 'Make it small' }).click()
    await expect(desk(window, ids.one).locator('.mini-chip')).toBeVisible()
    await desk(window, ids.one).locator('.mini-chip').click()
    await expect(miniPane).toBeVisible()
    // Big: the window goes full size and the browser docks beside the chat.
    await miniPane.getByRole('button', { name: 'See it big' }).click()
    await expect(desks(window)).toHaveCount(1)
    await expect(desk(window, ids.one).locator('.mini-pane')).toHaveCount(0)
    await expect(desk(window, ids.one).locator('.split-side.desk')).toBeVisible()
    await settled(window)
    // The full-size pane is back to its own mode (the saved "desktop" card: a 1440px
    // layout), not the mini's 1280px fit.
    await expect.poll(async () => (await layout()).inner, { timeout: 5_000 }).toBeGreaterThan(1380)
    if (shots) await window.screenshot({ path: shots('5-big') })
    // Back to the split: a mini again.
    await desk(window, ids.one).getByRole('button', { name: 'Back to the split' }).click()
    await expect(desks(window)).toHaveCount(2)
    await expect(miniPane).toBeVisible()
  } finally {
    await app.close().catch(() => {})
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})

test('split view: drag a result out of ⌘K onto the window', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-split-cmdk-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-split-cmdkp-'))
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  const { app, window } = await launch(data, proj)
  try {
    await window.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    const ids = await window.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const a = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const one = await window.cove.chatCreate(a)
      const two = await window.cove.chatCreate(a)
      await window.cove.chatUpdate(one, { title: 'First chat' })
      await window.cove.chatUpdate(two, { title: 'Advertiser research' })
      return { a, one, two }
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.evaluate(({ a, one }) => {
      const st = (window as unknown as { __store: Store }).__store.getState()
      st.setActive(a)
      st.selectChat(a, one)
    }, ids)
    await expect(desk(window, ids.one)).toBeVisible()
    const canvas = await desk(window, ids.one).boundingBox()

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
    })
    await window.locator('.cmdk-input').fill('adver')
    const result = window.locator('.cmdk-item', { hasText: 'Advertiser research' })
    const from = (await result.boundingBox())!
    await window.mouse.move(from.x + 40, from.y + from.height / 2)
    await window.mouse.down()
    await window.mouse.move(from.x + 60, from.y + from.height / 2 + 10, { steps: 4 })
    // The palette steps aside the moment the result is carried.
    await expect(window.locator('.cmdk-panel')).toHaveCount(0)
    await window.mouse.move(canvas!.x + canvas!.width * 0.85, canvas!.y + canvas!.height / 2, {
      steps: 12
    })
    await expect(window.locator('.split-ghost.new')).toBeVisible()
    if (shots) await window.screenshot({ path: shots('cmdk-dragging') })
    await window.mouse.up()
    await expect(desks(window)).toHaveCount(2)
    await settled(window)
    const [l, r] = await Promise.all([
      desk(window, ids.one).boundingBox(),
      desk(window, ids.two).boundingBox()
    ])
    expect(l!.x).toBeLessThan(r!.x)

    // A click is still a click: it opens the result, no split.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
    })
    await window.locator('.cmdk-input').fill('First chat')
    await window.locator('.cmdk-item', { hasText: 'First chat' }).click()
    await expect(window.locator('.cmdk-panel')).toHaveCount(0)
    await expect(desks(window)).toHaveCount(2)
  } finally {
    await app.close().catch(() => {})
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})

test('loose chats join a split, projects can be renamed, a chat moves into a project', async () => {
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-loose-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-loose-p-'))
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  const { app, window } = await launch(data, proj)
  try {
    await window.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    const ids = await window.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const a = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const home = (await window.cove.desktopChatHome!()).workspaceId
      const make = async (ws: string, title: string): Promise<string> => {
        const id = await window.cove.chatCreate(ws)
        await window.cove.chatUpdate(id, { title })
        window.cove.chatSave(
          id,
          JSON.stringify([
            { kind: 'msg', msg: { id: `u-${id}`, role: 'user', text: 'hi' } },
            { kind: 'msg', msg: { id: `a-${id}`, role: 'assistant', text: `Reply in ${title}.` } }
          ])
        )
        return id
      }
      return {
        a,
        home,
        p1: await make(a, 'Project chat'),
        l1: await make(home, 'Loose one'),
        l2: await make(home, 'Loose two')
      }
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })

    // A loose chat on screen (the Chats page), then the other one beside it.
    await window.evaluate(({ home, l1 }) => {
      const st = (window as unknown as { __store: Store }).__store.getState()
      st.selectChat(home, l1)
      st.setOverlay('chats')
    }, ids)
    await expect(desk(window, ids.l1).locator('.easy-assistant').first()).toContainText('Reply in')
    const draft = desk(window, ids.l1).locator('textarea').first()
    await draft.fill('draft that must survive')
    const ok = await window.evaluate(
      ({ home, l2 }) =>
        (window as unknown as { __store: Store }).__store.getState().openBeside(home, l2),
      ids
    )
    expect(ok).toBe(true)
    await expect(desks(window)).toHaveCount(2)
    await expect(focused(window)).toHaveAttribute('data-desk', ids.l2)
    await expect(desk(window, ids.l1).locator('.tile-project')).toHaveText('Chats')
    await expect(desk(window, ids.l1).locator('textarea').first()).toHaveValue(
      'draft that must survive'
    )
    // A project chat joins them too.
    await window.evaluate(
      ({ a, p1 }) => (window as unknown as { __store: Store }).__store.getState().openBeside(a, p1),
      ids
    )
    await expect(desks(window)).toHaveCount(3)
    // The split survives the store noticing the loose chats are not projects.
    await window.evaluate(() =>
      (window as unknown as { __store: Store }).__store.getState().refresh()
    )
    await window.waitForTimeout(500)
    await expect(desks(window)).toHaveCount(3)

    // Rename the project: double-click its name.
    const name = window.locator('.sidebar-item-name', { hasText: 'e2e-project' }).first()
    await name.dblclick()
    const input = window.locator('.sidebar-item-rename').first()
    await input.fill('Renamed project')
    await input.press('Enter')
    await expect(window.locator('.sidebar-item-name', { hasText: 'Renamed project' })).toHaveCount(
      1
    )
    const stored = await window.evaluate(async () =>
      (await window.cove.storeTree()).flatMap((g) => g.workspaces).map((w) => w.name)
    )
    expect(stored).toContain('Renamed project')

    // Move a loose chat into the project; its window keeps showing it.
    const moved = await window.evaluate(
      ({ a, l2 }) =>
        (window as unknown as { __store: Store }).__store
          .getState()
          .moveChatOut(l2, a, true) as Promise<boolean>,
      ids
    )
    expect(moved).toBe(true)
    const where = await window.evaluate(
      (id) =>
        (window as unknown as { __store: Store }).__store
          .getState()
          .split.tiles.find((t: { chat: string }) => t.chat === id) as { ws: string },
      ids.l2
    )
    expect(where.ws).toBe(ids.a)
    await expect(desk(window, ids.l2).locator('.tile-project')).toHaveText('Renamed project')
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
    rmSync(proj, { recursive: true, force: true })
  }
})
