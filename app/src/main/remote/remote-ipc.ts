import { app, BrowserWindow, ipcMain } from 'electron'
import { spawn } from 'node:child_process'
import { kvGet, kvSet } from '../store'
import { broadcastToWindows } from '../util'
import { parseProbe, probeScript, sshArgs, type ProbeResult, type RemoteEnv } from '../../shared/remote-env'
import { createRemoteEnvs } from './remote-envs'

/** The one store over the real kv table; agent.ts asks it where a chat runs. */
export const remoteEnvs = createRemoteEnvs({
  get: (k) => kvGet(k),
  set: (k, v) => kvSet(k, v)
})

/** Connects once with ssh in BatchMode (the Mac's keys only, never a prompt) and says what is there. */
/** A test run may swap in a stand-in ssh (unpackaged only); a real run always uses the system's. */
export const sshBinary = (): string =>
  (!app.isPackaged && process.env.COVE_E2E_SSH_BIN) || 'ssh'

export function probeRemote(env: RemoteEnv, sshBin = sshBinary()): Promise<ProbeResult> {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    const p = spawn(sshBin, sshArgs(env, probeScript(env.command || 'claude')), { shell: false })
    const t = setTimeout(() => p.kill('SIGKILL'), 20_000)
    p.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')))
    p.stderr.on('data', (c: Buffer) => (err += c.toString('utf8')))
    p.on('error', (e) => {
      clearTimeout(t)
      resolve(parseProbe('', e.message, 255, env))
    })
    p.on('close', (code) => {
      clearTimeout(t)
      resolve(parseProbe(out, err, code, env))
    })
  })
}

function trusted(
  e: Pick<Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  isDot: (w: BrowserWindow) => boolean
): boolean {
  const win = BrowserWindow.fromWebContents(e.sender)
  return !!win && !win.isDestroyed() && !isDot(win) && win.webContents === e.sender && e.senderFrame === e.sender.mainFrame
}

export function registerRemoteIpc(isDot: (w: BrowserWindow) => boolean): void {
  const guard =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (e: Electron.IpcMainInvokeEvent, ...args: A): R => {
      if (!trusted(e, isDot)) throw new Error('not allowed')
      return fn(...args)
    }
  const state = (): { envs: RemoteEnv[]; defaultId: string | null } => ({
    envs: remoteEnvs.list(),
    defaultId: remoteEnvs.defaultId()
  })
  const changed = (): void => broadcastToWindows('cloudenv:changed', null)

  ipcMain.handle('cloudenv:list', guard(state))
  ipcMain.handle(
    'cloudenv:add',
    guard((input: Partial<RemoteEnv>) => {
      const r = remoteEnvs.add(input)
      changed()
      return r
    })
  )
  ipcMain.handle(
    'cloudenv:remove',
    guard((id: string) => {
      remoteEnvs.remove(id)
      changed()
    })
  )
  ipcMain.handle(
    'cloudenv:set-default',
    guard((id: string | null) => {
      remoteEnvs.setDefault(id)
      changed()
    })
  )
  ipcMain.handle(
    'cloudenv:bind-chat',
    guard((chatId: string, envId: string | null) => remoteEnvs.bindChat(chatId, envId))
  )
  ipcMain.handle(
    'cloudenv:test',
    guard(async (id: string) => {
      const env = remoteEnvs.list().find((e) => e.id === id)
      return env
        ? probeRemote(env)
        : ({ ok: false, tmux: false, agent: false, line: 'That environment is gone.' } as ProbeResult)
    })
  )
}
