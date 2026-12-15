import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * A split window's mini browser on a COPY of the real stores, with a real responsive site: the page
 * must lay out at desktop width (~1280px) scaled to fit, never at the mini's own narrow width.
 *
 *   COVE_PERF_DATA=<data_copy folder> MINIFIT_SHOTS=<dir> MINIFIT_TAG=before|after
 *   [COVE_APP_OUT=<an older build inside app/>] [MINIFIT_URL=https://gitlab.com/explore]
 *   [MINIFIT_EXPECT=0 to record an old build] npx playwright test e2e/mini-fit-real.spec.ts
 *
 * Writes <tag>-light.png / <tag>-dark.png (the window with the page, drawn by CDP, laid over the mini).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.MINIFIT_SHOTS
const TAG = process.env.MINIFIT_TAG ?? 'after'
const URL_ = process.env.MINIFIT_URL ?? 'https://gitlab.com/explore'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA, 'set COVE_PERF_DATA (and MINIFIT_SHOTS)')

test('real data: the mini shows the desktop layout scaled down', async () => {
  test.setTimeout(180_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-minifit-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const name of ['cove.db', 'transcripts.sqlite'])
    for (const ext of ['', '-wal', '-shm'])
      if (existsSync(join(DATA!, name + ext)))
        execFileSync('/bin/cp', ['-c', join(DATA!, name + ext), join(data, name + ext)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...(process.env as Record<string, string>),
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    // Two chats of one real project, side by side: each window is narrow, so the browser is a mini.
    // A real project without a Conductor (its desk is a plain chat desk); two new chats in the COPY.
    const wsRow = execFileSync(
      '/usr/bin/sqlite3',
      [join(data, 'cove.db'), `select id, name from workspaces where conductorChatId is null order by name limit 1`],
      { encoding: 'utf8' }
    )
      .trim()
      .split('|')
    expect(wsRow[0]).toBeTruthy()
    const made = await page.evaluate(async (ws) => {
      const a = await window.cove.chatCreate(ws)
      const b = await window.cove.chatCreate(ws)
      await window.cove.chatUpdate(a, { title: 'Mini fit check' })
      await window.cove.chatUpdate(b, { title: 'Other window' })
      return { a, b }
    }, wsRow[0])
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const ids = { ws: wsRow[0], name: wsRow[1], ...made }
    expect(ids).toBeTruthy()
    await page.evaluate(({ ws, a, b }) => {
      const st = (window as unknown as { __store: { getState: () => Record<string, (...x: unknown[]) => void> } }).__store.getState()
      st.setActive(ws)
      st.selectChat(ws, a)
      st.openBeside(ws, b)
      st.focusTile(0)
    }, ids!)
    const desk = page.locator(`.workspace-view[data-desk="${ids!.a}"]`)
    await desk.locator('.workspace-toolbar').getByTitle('Browser', { exact: true }).click()
    const mini = desk.locator('.mini-pane')
    await expect(mini).toBeVisible()
    await page.evaluate(({ ws, a, url }) => window.cove.browserNavigate(`${ws}::${a}`, url), {
      ws: ids!.ws,
      a: ids!.a,
      url: URL_
    })
    const host = new URL(URL_).host
    const wcInfo = (): Promise<{ inner: number; zoom: number } | null> =>
      app.evaluate(async ({ webContents }, h) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().includes(h))
        if (!wc || wc.isLoading()) return null
        return {
          inner: (await wc.executeJavaScript('innerWidth')) as number,
          zoom: wc.getZoomFactor()
        }
      }, host)
    await expect.poll(wcInfo, { timeout: 60_000 }).not.toBeNull()
    await page.waitForTimeout(2500)
    const info = (await wcInfo())!
    console.log('MINIFIT', TAG, JSON.stringify({ project: ids!.name, url: URL_, ...info }))
    if (process.env.MINIFIT_EXPECT !== '0') {
      expect(info.inner).toBeGreaterThan(1100)
      expect(info.zoom).toBeLessThan(0.5)
    }
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (t) => (window as unknown as { __store: { getState: () => { setTheme: (x: string) => void } } }).__store.getState().setTheme(t),
        theme
      )
      await page.waitForTimeout(3000)
      if (!OUT) continue
      const b64 = await app.evaluate(async ({ webContents }, h) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().includes(h))!
        wc.debugger.attach('1.3')
        const r = (await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' })) as { data: string }
        wc.debugger.detach()
        return r.data
      }, host)
      const base = join(OUT, `${TAG}-${theme}`)
      writeFileSync(`${base}-page.png`, Buffer.from(b64, 'base64'))
      writeFileSync(`${base}-box.json`, JSON.stringify(await mini.boundingBox()))
      await page.screenshot({ path: `${base}-win.png` })
    }
  } finally {
    await app.close().catch(() => {})
  }
})
