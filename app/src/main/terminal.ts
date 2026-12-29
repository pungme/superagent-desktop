import { BrowserWindow, ipcMain } from 'electron'
import { statSync } from 'fs'
import { homedir } from 'os'
import { fixSpawnHelper } from './terminal-helper'
import { Terminals, type PtyLike } from './terminal-core'
import { fromMainWindow } from './remote-control'
import { onDeskGone } from './terminal-gone'
import { registerQuitDrain } from './quit-drain'
import { healthLog } from './health'

/**
 * The Terminal pane's side in main (2026-12-16, "a native terminal in Superagent"). node-pty
 * runs the person's login shell; the window's xterm draws it.
 *
 * Who can use it: only the app's main window, top frame (`fromMainWindow`: never the dot, never
 * a sub-frame, never a page of the browser pane, which has its own preload and no `cove`).
 * There is no MCP tool, hook or CLI path to it, so an agent can neither type into a tab nor
 * read it. (An agent's own shell can of course start its own processes as the same user; what
 * it cannot do is reach THIS pty.)
 */

let terms: Terminals | null = null

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadPty(): any {
  // Lazy and guarded: a build without the native module (Linux, a broken install) must still start.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('node-pty')
  fixSpawnHelper()
  return mod
}

function manager(isDot: (w: BrowserWindow | null) => boolean): Terminals {
  if (terms) return terms
  const send = (channel: string, payload: unknown): void => {
    for (const w of BrowserWindow.getAllWindows())
      if (!isDot(w) && !w.isDestroyed()) w.webContents.send(channel, payload)
  }
  terms = new Terminals({
    spawn: (file, args, opts) => {
      const pty = loadPty()
      return pty.spawn(file, args, { name: 'xterm-256color', ...opts }) as PtyLike
    },
    env: process.env,
    platform: process.platform,
    home: homedir(),
    dirExists: (p) => {
      try {
        return statSync(p).isDirectory()
      } catch {
        return false
      }
    },
    emitData: (id, data) => send('term:data', { id, data }),
    emitExit: (id, code) => send('term:exit', { id, code })
  })
  return terms
}

export function registerTerminalIpc(isDot: (w: BrowserWindow | null) => boolean): void {
  const ok = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean =>
    fromMainWindow(e as Electron.IpcMainInvokeEvent, isDot)
  const guard = <T>(e: Electron.IpcMainInvokeEvent, fn: (t: Terminals) => T): T => {
    if (!ok(e)) throw new Error('not allowed')
    return fn(manager(isDot))
  }
  ipcMain.handle('term:list', (e, desk: string) =>
    guard(e, (t) => (typeof desk === 'string' ? t.list(desk) : []))
  )
  ipcMain.handle('term:create', (e, desk: string, cwd: string, cols?: number, rows?: number) =>
    guard(e, (t) => {
      if (typeof desk !== 'string' || !desk) return { error: 'no conversation' }
      try {
        const tab = t.create(desk, typeof cwd === 'string' ? cwd : '', cols, rows)
        return tab ? { tab } : { error: 'Too many tabs open.' }
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) }
      }
    })
  )
  ipcMain.handle('term:kept', (e, id: string) => guard(e, (t) => t.kept(String(id))))
  ipcMain.on('term:write', (e, id: string, data: string) => {
    if (ok(e)) manager(isDot).write(String(id), data)
  })
  ipcMain.on('term:resize', (e, id: string, cols: number, rows: number) => {
    if (ok(e)) manager(isDot).resize(String(id), cols, rows)
  })
  ipcMain.on('term:close', (e, id: string) => {
    if (ok(e)) manager(isDot).close(String(id))
  })
  onDeskGone((desk) => terms?.closeDesk(desk))
  registerQuitDrain(async () => {
    const remaining = await terms?.shutdown()
    if (remaining) healthLog(`quit: ${remaining} terminal exit callback(s) missed the 2s deadline`)
  })
}

export function openTerminalCount(): number {
  return terms?.count() ?? 0
}
