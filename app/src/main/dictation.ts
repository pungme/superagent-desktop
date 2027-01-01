import { app, ipcMain, systemPreferences, type WebContents } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { accountEnv, claudeAccountToken, listAccounts } from './accounts'
import {
  cleanupWithClaude,
  type CleanupInput,
  type CleanupResult
} from '../shared/dictation-cleanup'
import { isKnownIncognito } from './incognito-ids'
import { frame } from '../shared/dictation-frames'

/**
 * Dictation's engine: Apple's on-device SpeechTranscriber in a helper of ours
 * (native/dictate.swift), kept running between dictations so its model stays
 * loaded. The page records the microphone as before and sends the samples
 * here; the helper sends the words back as they come, and everything heard
 * the moment the key is let go (tens of milliseconds, where Whisper in the page
 * transcribed the whole clip again).
 *
 * No audio leaves the Mac. The cleanup pass (shared/dictation-cleanup.ts) sends
 * the text, not the audio, to Claude when the person has it on.
 *
 * A Mac without the helper or before macOS 26 answers `unavailable`, and the
 * page falls back to Whisper in its worker.
 */

type Line =
  | { t: 'ready'; locale: string }
  | { t: 'assets'; progress: number }
  | { t: 'partial'; id: number; text: string }
  | { t: 'final'; id: number; text: string; ms: number }
  | { t: 'error'; id?: number; message: string }
  | { t: 'unavailable'; message: string }

function helperPath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'dictate')]
    : [join(__dirname, '../../native/dictate'), join(process.cwd(), 'native/dictate')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

let proc: ChildProcess | null = null
let ready: Promise<boolean> | null = null
let unavailable: string | null = null
/** Whose dictation is running, so the words go back to that window. */
let owner: { id: number; sender: WebContents } | null = null
const finals = new Map<number, (r: { text: string; ms: number } | null) => void>()

function toOwner(channel: string, payload: unknown): void {
  if (owner && !owner.sender.isDestroyed()) owner.sender.send(channel, payload)
}

function onLine(line: Line): void {
  if (line.t === 'partial') {
    if (owner?.id === line.id) toOwner('dictation:partial', { id: line.id, text: line.text })
  } else if (line.t === 'final') {
    finals.get(line.id)?.({ text: line.text, ms: line.ms })
    finals.delete(line.id)
  } else if (line.t === 'assets') {
    toOwner('dictation:assets', { progress: line.progress })
  } else if (line.t === 'error' && line.id !== undefined) {
    finals.get(line.id)?.(null)
    finals.delete(line.id)
    toOwner('dictation:error', { id: line.id, message: line.message })
  }
}

/** Start the helper (once) and wait until it can take audio; false when it cannot here. */
function ensureHelper(): Promise<boolean> {
  if (unavailable) return Promise.resolve(false)
  if (ready) return ready
  const bin = helperPath()
  if (!bin || process.platform !== 'darwin') {
    unavailable = 'no helper'
    return Promise.resolve(false)
  }
  ready = new Promise<boolean>((resolve) => {
    let settled = false
    const settle = (ok: boolean): void => {
      if (!settled) resolve(ok)
      settled = true
    }
    const p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] })
    proc = p
    let buf = ''
    p.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const raw = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        let line: Line
        try {
          line = JSON.parse(raw) as Line
        } catch {
          continue
        }
        if (line.t === 'ready') settle(true)
        else if (line.t === 'unavailable') {
          unavailable = line.message
          settle(false)
        } else if (line.t === 'error' && line.id === undefined) settle(false)
        onLine(line)
      }
    })
    p.stdin?.on('error', () => {})
    p.on('error', () => {
      unavailable = 'could not start'
      settle(false)
    })
    p.on('exit', () => {
      // Ended (a crash, or the app quitting): the next dictation starts it again.
      proc = null
      ready = null
      for (const done of finals.values()) done(null)
      finals.clear()
      settle(false)
    })
    // The model is downloaded by the system the first time; that can take a while.
    setTimeout(() => settle(false), 120_000)
  })
  return ready
}

/** Start the speech helper ahead of the first hold-to-talk, so the first press does not pay its start-up. */
export function warmDictation(): void {
  if (process.env.COVE_E2E_FAKE_AUDIO) return
  void ensureHelper()
}

function write(kind: 'S' | 'A' | 'E' | 'X', payload?: Buffer): void {
  if (proc?.stdin?.writable) proc.stdin.write(frame(kind, payload))
}

/**
 * The most likely account to clean up with first: the default Claude account,
 * then the others; ones out of allowance or signed out are skipped, and a
 * refusal (429, expired) moves on to the next.
 */
async function* cleanupTokens(): AsyncGenerator<string> {
  if (process.env.COVE_E2E_CLEANUP_TOKEN_FILE && !app.isPackaged) {
    yield readFileSync(process.env.COVE_E2E_CLEANUP_TOKEN_FILE, 'utf8').trim()
    return
  }
  const now = Date.now()
  const accounts = listAccounts('claude')
    .filter((a) => !a.needsAuth && !(a.limitedUntil && a.limitedUntil > now))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
  for (const a of accounts) {
    const token =
      a.kind === 'token'
        ? (accountEnv(a.id).CLAUDE_CODE_OAUTH_TOKEN ?? null)
        : await claudeAccountToken(a.id).catch(() => null)
    if (token) yield token
  }
}

export async function cleanup(input: CleanupInput): Promise<CleanupResult> {
  let last: CleanupResult = { text: input.raw.trim(), cleaned: false, ms: 0, why: 'no account' }
  const t0 = Date.now()
  for await (const token of cleanupTokens()) {
    last = await cleanupWithClaude(token, input)
    // An account that refuses (out of allowance, signed out) gives way to the next.
    if (last.cleaned || !/^http (401|403|429)$/.test(last.why ?? '')) break
  }
  return { ...last, ms: Date.now() - t0 }
}

/** macOS's "Play user interface sound effects"; on unless the person turned it off. */
function systemSoundsOn(): boolean {
  if (process.platform !== 'darwin') return true
  try {
    const v = systemPreferences.getUserDefault('com.apple.sound.uiaudio.enabled', 'integer')
    // Never set reads as 0 here, and never set means on.
    const set = systemPreferences.getUserDefault('com.apple.sound.uiaudio.enabled', 'string')
    return set === '' || v !== 0
  } catch {
    return true
  }
}

export function registerDictationIpc(): void {
  // Warm the helper and its model before the first press.
  ipcMain.handle('dictation:prepare', async () => ({
    ok: await ensureHelper(),
    why: unavailable
  }))
  ipcMain.handle(
    'dictation:start',
    async (e, id: number, opts: { words?: string[]; locale?: string }) => {
      if (!(await ensureHelper())) return { ok: false, why: unavailable ?? 'not ready' }
      owner = { id, sender: e.sender }
      const words = (opts?.words ?? []).filter((w) => typeof w === 'string').slice(0, 100)
      write('S', Buffer.from(JSON.stringify({ id, words, locale: opts?.locale })))
      return { ok: true }
    }
  )
  ipcMain.on('dictation:audio', (_e, id: number, samples: Float32Array | ArrayBuffer) => {
    if (owner?.id !== id) return
    const bytes =
      samples instanceof ArrayBuffer
        ? Buffer.from(samples)
        : Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
    write('A', bytes)
  })
  ipcMain.handle('dictation:end', (_e, id: number) => {
    if (owner?.id !== id || !proc) return null
    return new Promise<{ text: string; ms: number } | null>((resolve) => {
      finals.set(id, resolve)
      write('E')
      setTimeout(() => {
        if (finals.delete(id)) resolve(null)
      }, 8000)
    })
  })
  ipcMain.on('dictation:cancel', (_e, id: number) => {
    if (owner?.id !== id) return
    owner = null
    write('X')
  })
  ipcMain.handle('dictation:cleanup', (_e, input: CleanupInput) => {
    const raw = String(input?.raw ?? '')
    // The window does not ask for an incognito chat; this holds if one ever does.
    if (typeof input?.chatId === 'string' && isKnownIncognito(input.chatId))
      return { text: raw.trim(), cleaned: false, ms: 0, why: 'incognito' }
    return cleanup({
      raw,
      words: Array.isArray(input?.words) ? input.words.map(String).slice(0, 200) : [],
      before: typeof input?.before === 'string' ? input.before : '',
      context: typeof input?.context === 'string' ? input.context : ''
    })
  })
  ipcMain.handle('dictation:system-sounds', () => systemSoundsOn())
  app.on('will-quit', () => proc?.kill())
}
