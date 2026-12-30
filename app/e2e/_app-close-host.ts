/**
 * Not the app: only the part that keeps and shows apps people make (user-app-view.ts), in a hidden window. Opens an app, closes it
 * while its page is slow to go, opens it again and lets the new page save first. Built and run by user-app-close.spec.ts.
 */
import { app, BrowserWindow } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { registerPdfScheme } from '../src/main/pdf-scheme'
import { appPage, closeApp, placeApp, setUserAppsRoot } from '../src/main/user-app-view'

const data = process.env.APP_CLOSE_DATA!
const ID = 'closedopened'
app.setPath('userData', data)
app.setActivationPolicy?.('prohibited')
registerPdfScheme()
app.on('window-all-closed', () => undefined)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

void app.whenReady().then(async () => {
  const dir = join(data, 'apps', ID)
  const at = { x: 0, y: 0, width: 800, height: 600 }
  mkdirSync(join(dir, 'files'), { recursive: true })
  writeFileSync(join(dir, 'files', 'index.html'), '<!doctype html><title>One</title>')
  setUserAppsRoot(join(data, 'apps'))
  const window = new BrowserWindow({ show: false, width: 900, height: 700 })
  const js = (code: string): Promise<unknown> => appPage(ID)!.executeJavaScript(code, true).catch(() => null)
  const opened = async (): Promise<void> => {
    await placeApp(window, ID, at)
    while (!(await js(`location.protocol === 'sa-app:' && document.readyState === 'complete'`))) await wait(5)
  }
  await opened()
  await js(`addEventListener('pagehide', () => { const t = Date.now(); while (Date.now() - t < 450);
    superagent.data.set('a', 'older'); superagent.data.set('b', 'late') }); 0`)
  closeApp(ID)
  await opened()
  // Handed over at once, not after the page's own 200 ms: it is there before the older page's.
  await js(`superagent.data.set('a', 'newer'); dispatchEvent(new PageTransitionEvent('pagehide')); 0`)
  await wait(3500)
  const page = await js(`[superagent.data.get('a'), superagent.data.get('b')]`)
  writeFileSync(join(data, 'result.json'), JSON.stringify({ page, disk: JSON.parse(readFileSync(join(dir, 'data.json'), 'utf8')) }))
  app.exit(0)
})
