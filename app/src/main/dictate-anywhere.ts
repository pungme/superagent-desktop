import {
  app,
  globalShortcut,
  ipcMain,
  Notification,
  powerMonitor,
  type WebContents
} from 'electron'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { appleAsk } from './apple-model'
import { barPageForDictation, dotAvailable } from './dot'
import { kvGet, kvSet } from './store'
import { micAccess } from './mic'
import { QUIET } from './quiet'
import { createDictateAnywhere, type DictateDeps, type FocusRead } from './dictate-anywhere-core'
import { DICTATE_ANYWHERE_HOTKEY } from '../shared/dictate-anywhere'

/**
 * Dictate anywhere (beta only, with Superagent Control: shared/dot-gate.ts). Press the shortcut
 * in any app, speak, press again: the words are shaped for where the person is writing (an email,
 * a text message, a code note…) and typed into that field. Design:
 * .superagent/dictation-everywhere/DESIGN.md.
 *
 * Everything stays on the Mac: the speech engine is Apple's on-device one (dictation.ts), the
 * rewrite is Apple's on-device model (apple-model.ts) or, without it, plain rules. Nothing is sent
 * out. Off until the person turns it on (kv `dictate.anywhere` = '1', Settings → General).
 */

const KEY = 'dictate.anywhere'

export function dictateAnywhereOn(): boolean {
  if (!dotAvailable()) return false
  try {
    return kvGet(KEY) === '1'
  } catch {
    return false
  }
}

function helperPath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'focusctx')]
    : [join(__dirname, '../../native/focusctx'), join(process.cwd(), 'native/focusctx')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

function run(
  args: string[],
  stdin?: string,
  timeoutMs = 3000
): Promise<Record<string, unknown> | null> {
  const bin = helperPath()
  if (!bin) return Promise.resolve(null)
  return new Promise((resolve) => {
    const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    const t = setTimeout(() => {
      p.kill()
      resolve(null)
    }, timeoutMs)
    p.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')))
    p.on('error', () => {
      clearTimeout(t)
      resolve(null)
    })
    p.on('close', () => {
      clearTimeout(t)
      try {
        resolve(JSON.parse(out.trim().split('\n').pop() ?? '') as Record<string, unknown>)
      } catch {
        resolve(null)
      }
    })
    p.stdin.on('error', () => {})
    p.stdin.end(stdin ?? '')
  })
}

let page: WebContents | null = null
let waiter: ((m: { t: string; ok?: boolean; text?: string }) => void) | null = null

function ask(
  cmd: 'start' | 'stop' | 'cancel',
  ms: number
): Promise<{ t: string; ok?: boolean; text?: string } | null> {
  return new Promise((resolve) => {
    if (!page || page.isDestroyed()) return resolve(null)
    const t = setTimeout(() => {
      waiter = null
      resolve(null)
    }, ms)
    waiter = (m) => {
      clearTimeout(t)
      waiter = null
      resolve(m)
    }
    page.send('dictate-anywhere:cmd', cmd)
  })
}

function cue(kind: 'start' | 'done' | 'fail'): void {
  if (QUIET || process.platform !== 'darwin') return
  const sound = kind === 'start' ? 'Tink' : kind === 'done' ? 'Pop' : 'Basso'
  execFile('afplay', [`/System/Library/Sounds/${sound}.aiff`], () => {})
}

const deps: DictateDeps = {
  async readContext() {
    const r = await run(['ctx'])
    return r ? (r as unknown as FocusRead) : null
  },
  async requestAccessibility() {
    await run(['request'], undefined, 5000)
  },
  async micOk() {
    return (await micAccess()) === 'granted'
  },
  async startListening() {
    page = await barPageForDictation()
    const r = await ask('start', 6000)
    // No answer in time (a system prompt in the way): it must not open the microphone later.
    if (!r?.ok && page && !page.isDestroyed()) page.send('dictate-anywhere:cmd', 'cancel')
    return !!r?.ok
  },
  async stopListening() {
    const r = await ask('stop', 9000)
    return typeof r?.text === 'string' ? r.text : ''
  },
  async rewrite(prompt, instructions) {
    const a = await appleAsk(prompt, {
      instructions,
      maxTokens: 500,
      temperature: 0.2,
      timeoutMs: 3500
    })
    return a?.text ?? null
  },
  async insert(text, pid, field) {
    const args = [
      'insert',
      ...(pid ? ['--pid', String(pid)] : []),
      ...(field ? ['--field', field] : [])
    ]
    const r = await run(args, text, 4000)
    if (!r) return { ok: false, why: 'helper missing' }
    return { ok: r.ok === true, why: typeof r.why === 'string' ? r.why : undefined }
  },
  say(line) {
    if (QUIET || !Notification.isSupported()) return
    new Notification({ title: 'Dictate anywhere', body: line, silent: true }).show()
  },
  cue,
  denied: () => []
}

const engine = createDictateAnywhere(deps)
let held: string | null = null

function sync(): void {
  if (held) globalShortcut.unregister(held)
  held = null
  if (!dictateAnywhereOn()) return
  try {
    if (globalShortcut.register(DICTATE_ANYWHERE_HOTKEY, () => void engine.press()))
      held = DICTATE_ANYWHERE_HOTKEY
  } catch {
    /* another app has it */
  }
}

export function registerDictateAnywhere(): void {
  ipcMain.on('dictate-anywhere:reply', (e, m: { t: string; ok?: boolean; text?: string }) => {
    // Only the page we asked.
    if (!page || e.sender.id !== page.id) return
    waiter?.(m)
  })
  ipcMain.handle('dictate-anywhere:get', () => ({
    available: dotAvailable(),
    on: dictateAnywhereOn(),
    hotkey: DICTATE_ANYWHERE_HOTKEY,
    registered: held !== null,
    helper: helperPath() !== null
  }))
  ipcMain.handle('dictate-anywhere:set', async (_e, on: boolean) => {
    if (!dotAvailable()) return { ok: false, why: 'beta only' }
    kvSet(KEY, on ? '1' : '0')
    sync()
    // Ask for Accessibility now, in place, with the system's own prompt: the person answers it.
    if (on) {
      const t = await run(['trusted'])
      if (t && t.trusted === false) await run(['request'], undefined, 5000)
    } else void engine.cancel()
    return { ok: true, on: dictateAnywhereOn(), registered: held !== null }
  })
  app.whenReady().then(sync)
  // The second press is not coming (dot.ts micOff closes the microphone itself).
  powerMonitor.on('suspend', () => void engine.cancel())
  powerMonitor.on('lock-screen', () => void engine.cancel())
  powerMonitor.on('user-did-resign-active', () => void engine.cancel())
  app.on('will-quit', () => {
    void engine.cancel()
    if (held) globalShortcut.unregister(held)
  })
}
