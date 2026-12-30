/**
 * Not the app: only the part that keeps and shows apps people make (user-app-view.ts), in a hidden window. Opens an app, closes it
 * while its page is slow to go, opens it again and lets the new page save first, in five ways. Built and run by user-app-close.spec.ts.
 */
import { app, BrowserWindow } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { registerPdfScheme } from '../src/main/pdf-scheme'
import { appPage, closeApp, placeApp, setUserAppsRoot } from '../src/main/user-app-view'

const data = process.env.APP_CLOSE_DATA!
app.setPath('userData', data)
app.setActivationPolicy?.('prohibited')
registerPdfScheme()
app.on('window-all-closed', () => undefined)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

void app.whenReady().then(async () => {
  const at = { x: 0, y: 0, width: 800, height: 600 }
  setUserAppsRoot(join(data, 'apps'))
  const window = new BrowserWindow({ show: false, width: 900, height: 700 })
  const result: Record<string, unknown> = {}

  /** `going`: what the first page does as it goes. `then`: what happens after the reopened one saved its newer value. */
  async function one(id: string, going: string, then?: (a: { js: typeof js; opened: typeof opened }) => Promise<unknown>): Promise<void> {
    const dir = join(data, 'apps', id)
    mkdirSync(join(dir, 'files'), { recursive: true })
    writeFileSync(join(dir, 'files', 'index.html'), '<!doctype html><title>One</title>')
    await opened()
    await js(`addEventListener('pagehide', () => { const t = Date.now(), busy = (ms) => { while (Date.now() - t < ms); }, d = superagent.data; ${going} }); 0`)
    closeApp(id)
    await opened()
    // Handed over at once, not after the page's own 200 ms: it is there before the older page's.
    await js(`superagent.data.set('a', 'newer'); dispatchEvent(new PageTransitionEvent('pagehide')); 0`)
    await then?.({ js, opened })
    await wait(1800)
    const page = appPage(id) ? await js(`[superagent.data.get('a'), superagent.data.get('b')]`) : null
    result[id] = { page, disk: JSON.parse(readFileSync(join(dir, 'data.json'), 'utf8')) }
    closeApp(id)

    function js(code: string): Promise<unknown> {
      return appPage(id)!.executeJavaScript(code, true).catch(() => null)
    }
    async function opened(): Promise<void> {
      await placeApp(window, id, at)
      while (!(await js(`location.protocol === 'sa-app:' && document.readyState === 'complete' && !window.old`))) await wait(5)
    }
  }

  const slow = `busy(450); d.set('a', 'older'); d.set('b', 'late')`
  await one('firstsaves1x', slow)
  await one('firstsaves2x', `busy(250); d.set('b', 'late'); busy(440); d.set('a', 'older')`)
  await one('newreloaded1', slow, async ({ js, opened }) => {
    await js(`window.old = 1; location.reload(); 0`)
    await opened()
  })
  await one('openedthrice', slow, async ({ opened }) => {
    closeApp('openedthrice')
    await opened()
  })
  await one('closedatlast', slow, async () => closeApp('closedatlast'))
  writeFileSync(join(data, 'result.json'), JSON.stringify(result))
  app.exit(0)
}).catch((e) => {
  console.error(e)
  app.exit(1)
})
