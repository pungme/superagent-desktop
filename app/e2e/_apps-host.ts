/**
 * Not the app: only the part of it that keeps and shows apps people make (user-app-view.ts, apps-rpc.ts, the store), in a
 * hidden window, answering a stand-in phone on this Mac over plain HTTP. No relay, no pairing, no agents, nothing of the
 * person's. `user-app-on-phone.spec.ts` builds and drives it; the iOS tests can use the same one (APPS_HOST in AppHostTests).
 */
import { app, BrowserWindow } from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { appsRpc } from '../src/main/companion/apps-rpc'
import { getDb, initStore } from '../src/main/store'
import { appPage, closeApp, placeApp, setUserAppsRoot } from '../src/main/user-app-view'
import { addAppRow, appRow, ensureUserApps } from '../src/main/user-apps-store'
import { registerPdfScheme } from '../src/main/pdf-scheme'

const data = process.env.APPS_HOST_DATA!
const rows = JSON.parse(process.env.APPS_HOST_ROWS!) as { id: string; name: string; origin: 'made' | 'received'; page: string; data?: object }[]
process.on('uncaughtException', (e) => {
  console.error('[apps-host]', e)
  app.exit(1)
})
app.setPath('userData', data)
app.setActivationPolicy?.('prohibited')
registerPdfScheme()
app.on('window-all-closed', () => undefined)

void app.whenReady().then(async () => {
  initStore()
  ensureUserApps(getDb())
  const root = join(data, 'apps')
  setUserAppsRoot(root)
  for (const r of rows) {
    mkdirSync(join(root, r.id, 'files'), { recursive: true })
    writeFileSync(join(root, r.id, 'files', 'index.html'), r.page)
    if (r.data && !existsSync(join(root, r.id, 'data.json'))) writeFileSync(join(root, r.id, 'data.json'), JSON.stringify(r.data))
    if (!appRow(getDb(), r.id))
      addAppRow(getDb(), { id: r.id, name: r.name, icon: 'food', color: 'blue', chatId: `chat-${r.id}`, spaceId: null, createdAt: 1, origin: r.origin })
  }
  const window = new BrowserWindow({ show: false, width: 900, height: 700 })
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', () => {
      void (async () => {
        const b = JSON.parse(Buffer.concat(parts).toString() || '{}')
        if (req.url === '/rpc') return appsRpc(b.method, b.params, 'test-phone')
        // The person at the Mac: the app on screen there, or off it.
        if (req.url === '/show') return placeApp(window, b.id, b.on ? { x: 0, y: 0, width: 800, height: 600 } : null).then(() => ({}))
        if (req.url === '/close') return (closeApp(b.id), {})
        if (req.url === '/in') return { value: (await appPage(b.id)?.executeJavaScript(b.code, true)) ?? null }
        return null
      })().then(
        (r) => res.end(JSON.stringify(r)),
        (e: Error) => res.writeHead(500).end(JSON.stringify({ threw: String(e.stack) }))
      )
    })
  })
  server.listen(Number(process.env.APPS_HOST_PORT || 0), '127.0.0.1', () => {
    writeFileSync(join(data, 'port'), String((server.address() as { port: number }).port))
  })
})
