import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { join } from 'path'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import { execFileSync } from 'child_process'

/**
 * "why cant i have chat and browser side by side?" (2026-12-14, the sidebar's CHATS list: chats
 * with no project). Those chats are drawn `plain` and had no toolbar at all, so no Browser button
 * and no Side by side / Browser first switch. On a COPY of the person's stores (COVE_PERF_DATA, a
 * clone this spec may write), CHATSBR_SHOTS=<dir>: open a real no-project chat, its bar has
 * Browser (no Files / Todo, the chat's title), the page opens beside the chat, the switch is there
 * and goes Browser first and back; at 1440 and 900 wide, light and dark. The page is a native
 * view: pictures are the window and its views stacked (_compose-layers.py).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CHATSBR_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and CHATSBR_SHOTS')

function quietEntry(out: string): string {
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

async function layers(app: ElectronApplication, file: string): Promise<void> {
  const parts = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const out: { png: string; x: number; y: number; w: number; h: number }[] = []
    const sz = win.getContentSize()
    out.push({
      png: (await win.webContents.capturePage()).toPNG().toString('base64'),
      x: 0,
      y: 0,
      w: sz[0],
      h: sz[1]
    })
    for (const v of win.contentView.children as Electron.WebContentsView[]) {
      if (!v.webContents || !v.getVisible()) continue
      const b = v.getBounds()
      if (b.width < 2 || b.x < -1000) continue
      const img = await v.webContents.capturePage()
      out.push({ png: img.toPNG().toString('base64'), x: b.x, y: b.y, w: b.width, h: b.height })
    }
    return out
  })
  const json = file.replace(/\.png$/, '.json')
  writeFileSync(json, JSON.stringify(parts))
  execFileSync('python3', [join(__dirname, '..', 'scripts', '_compose-layers.py'), json, file])
  rmSync(json)
}

test('real data: a chat with no project opens the browser side by side', async () => {
  test.setTimeout(300_000)
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(
      `<!doctype html><title>Side by side</title><body style="font:20px -apple-system;padding:48px;background:#f4f1ea">` +
        `<h1>A page beside a chat with no project</h1><p>Opened from the Browser button in the chat's bar.</p></body>`
    )
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const pageUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  mkdirSync(OUT!, { recursive: true })
  const app = await electron.launch({
    args: [quietEntry(APP_OUT)],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: DATA!, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    // A real chat of the Chats list (no project): the newest one with messages.
    const home = await page.evaluate(() => window.cove.desktopChatHome?.())
    expect(home).toBeTruthy()
    type Store = {
      getState: () => {
        loadChats: (ws: string) => Promise<void>
        chats: Record<string, { id: string; title: string | null }[] | undefined>
        setOverlay: (o: string) => void
        selectChat: (ws: string, chat: string) => void
      }
    }
    const picked = await page.evaluate(async (ws) => {
      const st = (window as unknown as { __store: Store }).__store
      await st.getState().loadChats(ws)
      const list = st.getState().chats[ws] ?? []
      const c = list.find((x) => x.title) ?? list[0]
      return c ? { id: c.id, title: c.title ?? 'New chat', count: list.length } : null
    }, home!.workspaceId)
    expect(picked).toBeTruthy()
    const chatId = picked!.id
    const title = picked!.title
    console.log(`chat: ${title} (${chatId}), ${picked!.count} chats with no project`)
    // The pane opens on this page rather than a blank tab.
    await page.evaluate(
      ([k, u]) => localStorage.setItem(k, u),
      [`paneUrl:${home!.workspaceId}::${chatId}`, pageUrl]
    )
    await page.evaluate(
      ([ws, id]) => {
        const st = (window as unknown as { __store: Store }).__store.getState()
        st.setOverlay('chats')
        st.selectChat(ws, id)
      },
      [home!.workspaceId, chatId]
    )
    const bar = page.locator('.workspace-toolbar.plain-toolbar:visible')
    await expect(bar).toHaveCount(1, { timeout: 20_000 })
    await expect(bar.locator('.tile-files-btn')).toHaveCount(0)
    await expect(bar.locator('.tile-todo-btn')).toHaveCount(0)
    await expect(bar.locator('.workspace-title')).toHaveText(
      new RegExp(title.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    )
    await page.waitForTimeout(800)
    await layers(app, join(OUT!, '1440-light-before.png'))

    await bar.locator('button', { hasText: 'Browser' }).click()
    await expect
      .poll(
        () =>
          app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL())),
        { timeout: 20_000 }
      )
      .toContain(pageUrl)
    const sideBtn = bar.getByRole('button', { name: 'Side by side' })
    await expect(sideBtn).toBeVisible()
    await expect(sideBtn).toHaveAttribute('aria-pressed', 'true')
    // The chat and the page share the row, side by side.
    const geo = await page.evaluate(() => {
      const r = (q: string): DOMRect | null =>
        [...document.querySelectorAll<HTMLElement>(q)]
          .find((e) => e.offsetParent !== null)
          ?.getBoundingClientRect() ?? null
      const chat = r('.chats-host .split-chat') ?? r('.chats-host textarea.easy-input')
      const desk = r('.chats-host .split-side.desk')
      return { chat: chat && [chat.x, chat.width], desk: desk && [desk.x, desk.width] }
    })
    console.log('1440 geometry', JSON.stringify(geo))
    expect(geo.desk?.[1]).toBeGreaterThan(200)
    await page.waitForTimeout(1500)
    await layers(app, join(OUT!, '1440-light-side-by-side.png'))

    await bar.getByRole('button', { name: 'Browser first' }).click()
    await page.waitForTimeout(1500)
    await layers(app, join(OUT!, '1440-light-browser-first.png'))
    await bar.getByRole('button', { name: 'Side by side' }).click()
    await page.waitForTimeout(1000)

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700))
    await page.waitForTimeout(1500)
    await layers(app, join(OUT!, '900-light-side-by-side.png'))

    await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'dark'))
    await page.evaluate(() => localStorage.setItem('cove.theme', 'dark'))
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await page.waitForTimeout(1200)
    await layers(app, join(OUT!, '900-dark-side-by-side.png'))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.waitForTimeout(1500)
    await layers(app, join(OUT!, '1440-dark-side-by-side.png'))
  } finally {
    await app.close()
    server.close()
  }
})
