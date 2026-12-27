import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { kvGet } from './store'
import {
  DOING_INSTRUCTIONS,
  QUICK_INSTRUCTIONS,
  TITLE_INSTRUCTIONS,
  cleanAppleTitle,
  clipForOnDevice,
  mayAnswerDirectly,
  parseQuick,
  type AppleAnswer,
  type AppleModelKind,
  type AppleStatus,
  type QuickReply
} from '../shared/apple-model'

/**
 * Apple's language models through native/fm (shared/apple-model.ts has the rules). Main only: one
 * long-lived helper, started on first use, spoken to in NDJSON. Every call answers null when Apple
 * Intelligence cannot answer (an Intel Mac, switched off, the model still downloading, a test run,
 * the person's `apple.model` = '0'), and the caller keeps its old path (the agent's CLI).
 */

let proc: ChildProcess | null = null
let ready: Promise<boolean> | null = null
let nextId = 0
const waiting = new Map<number, (ev: Record<string, unknown>) => void>()
const streams = new Map<number, (text: string) => void>()
let statusWaiter: ((s: AppleStatus | null) => void) | null = null
let missing = false
let status: { at: number; value: AppleStatus | null } | null = null
/** PCC refused this helper (no entitlement on a Developer ID build): ask on-device directly. */
let pccRefused = false
let idleTimer: NodeJS.Timeout | null = null

const STATUS_TTL = 10 * 60_000
const IDLE_MS = 10 * 60_000

const PCC_TEAM = 'TNNFV3EQZN'
const PCC_ID = 'dev.superagent.app.fm'
let localPcc: { path: string | null } | null = null

/**
 * A PCC-entitled helper installed on THIS Mac by native/install-pcc-helper.py (signed with the team's
 * development profile, which lists the Mac): `<userData>/pcc/SuperagentFM.app`. The shipped Developer ID
 * build has no PCC (Apple's profile for it carries none), so this is how a Mac registered on the team gets
 * Apple's servers. Used only when its signature is valid and names our team, our identifier and the PCC
 * entitlement: a binary dropped there by anything else is never started (it would run as Superagent's
 * child). Checked once per run.
 */
function localPccHelper(): string | null {
  if (localPcc) return localPcc.path
  localPcc = { path: null }
  try {
    const bundle = join(app.getPath('userData'), 'pcc', 'SuperagentFM.app')
    const bin = join(bundle, 'Contents', 'MacOS', 'fm')
    if (!existsSync(bin)) return null
    execFileSync('codesign', ['--verify', '--strict', bundle], { stdio: 'ignore', timeout: 10_000 })
    // codesign -d writes its report to stderr.
    const report = execFileSync('sh', ['-c', 'codesign -dv --verbose=2 "$1" 2>&1', 'sh', bundle], {
      encoding: 'utf8',
      timeout: 10_000
    })
    const ents = execFileSync('codesign', ['-d', '--entitlements', ':-', bundle], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000
    })
    const ok =
      report.includes(`Identifier=${PCC_ID}`) &&
      report.includes(`TeamIdentifier=${PCC_TEAM}`) &&
      /com\.apple\.developer\.private-cloud-compute<\/key>\s*<true\/>/.test(ents)
    if (ok) localPcc = { path: bin }
  } catch {
    /* not signed as it must be: the bundled helper it is */
  }
  return localPcc.path
}

function helperPath(): string | null {
  const local = localPccHelper()
  if (local) return local
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'fm')]
    : [join(__dirname, '../../native/fm'), join(process.cwd(), 'native/fm')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

/**
 * Private Cloud Compute needs Apple's managed entitlement, which this Developer ID build does not
 * carry (measured 2026-12-17: every request fails, ModelManagerError 1046; iOS even ends the app).
 * The helper checks its own signature for the entitlement before it touches PCC (`pccEntitled` in
 * fm.swift) and answers `notEntitled` without it, so asking is safe and the menu can say so.
 * COVE_APPLE_PCC=0 never asks at all.
 */
function pccSwitchedOn(): boolean {
  return process.env.COVE_APPLE_PCC !== '0'
}

/** Why Apple's models are not offered here, for the menu's words: switched off, or the platform. */
export function appleWhyOff(): 'off' | 'platform' {
  if (process.env.COVE_APPLE_MODEL === '0') return 'off'
  try {
    if (kvGet('apple.model') === '0') return 'off'
  } catch {
    /* store not open yet */
  }
  return 'platform'
}

/** Off where it cannot work or must not run; the person can turn it off with kv `apple.model` = '0'. */
export function appleModelAllowed(): boolean {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return false
  if (process.env.COVE_APPLE_MODEL === '0') return false
  // A test run never talks to the real model unless it asks to.
  if (process.env.COVE_USER_DATA && process.env.COVE_E2E_APPLE !== '1') return false
  try {
    if (kvGet('apple.model') === '0') return false
  } catch {
    /* store not open yet */
  }
  return !missing
}

function onLine(raw: string): void {
  let ev: Record<string, unknown>
  try {
    ev = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return
  }
  const id = typeof ev.id === 'number' ? ev.id : 0
  if (ev.t === 'status') {
    statusWaiter?.({
      onDevice: String(ev.onDevice ?? 'unavailable'),
      pcc: String(ev.pcc ?? 'unavailable'),
      quota: (ev.quota as AppleStatus['quota']) ?? null
    })
    statusWaiter = null
  } else if (ev.t === 'delta') {
    streams.get(id)?.(String(ev.text ?? ''))
  } else if (ev.t === 'done' || ev.t === 'error') {
    const w = waiting.get(id)
    waiting.delete(id)
    streams.delete(id)
    w?.(ev)
  }
}

function ensure(): Promise<boolean> {
  if (proc && proc.stdin?.writable && ready) return ready
  if (!appleModelAllowed()) return Promise.resolve(false)
  const bin = helperPath()
  if (!bin) {
    missing = true
    return Promise.resolve(false)
  }
  const p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] })
  proc = p
  ready = new Promise<boolean>((resolve) => {
    let buf = ''
    let up = false
    const t = setTimeout(() => resolve(false), 5000)
    p.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (!up && line.includes('"ready"')) {
          up = true
          clearTimeout(t)
          resolve(true)
          continue
        }
        onLine(line)
      }
    })
    p.on('error', () => {
      missing = true
      clearTimeout(t)
      resolve(false)
    })
  })
  p.stdin?.on('error', () => {})
  p.on('exit', () => {
    if (proc === p) {
      proc = null
      ready = null
    }
    for (const w of waiting.values()) w({ t: 'error', code: 'other', message: 'helper exited' })
    waiting.clear()
    streams.clear()
    statusWaiter?.(null)
    statusWaiter = null
  })
  return ready
}

function touch(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(stopAppleModel, IDLE_MS)
  idleTimer.unref?.()
}

function write(o: unknown): boolean {
  if (!proc?.stdin?.writable) return false
  proc.stdin.write(JSON.stringify(o) + '\n')
  touch()
  return true
}

/** What the Mac can do now (cached 10 min), or null when the helper cannot run. */
export async function appleStatus(fresh = false): Promise<AppleStatus | null> {
  if (!fresh && status && Date.now() - status.at < STATUS_TTL) return status.value
  if (!(await ensure())) return null
  const value = await new Promise<AppleStatus | null>((resolve) => {
    const prev = statusWaiter
    statusWaiter = (s) => {
      prev?.(s)
      resolve(s)
    }
    if (!write({ t: 'status', pcc: pccSwitchedOn() })) resolve(null)
    setTimeout(() => resolve(null), 3000)
  })
  status = { at: Date.now(), value }
  return value
}

/** Load the model ahead of a request the person is about to make (the Dot opening). */
export async function prewarmAppleModel(): Promise<void> {
  const s = await appleStatus()
  if (s?.onDevice === 'available') write({ t: 'prewarm' })
}

export interface AppleAskOptions {
  instructions?: string
  model?: AppleModelKind
  maxTokens?: number
  temperature?: number
  timeoutMs?: number
  onText?: (soFar: string) => void
  /** Stops the request (the helper cancels it); the answer is then null. */
  signal?: AbortSignal
  /** Why there is no answer, when the helper said (code: unavailable, guardrail, context, quota…). */
  onError?: (code: string, message: string) => void
}

/** One answer from Apple's model, or null (unavailable, refused, too slow). Never throws. */
export async function appleAsk(
  prompt: string,
  opts: AppleAskOptions = {}
): Promise<AppleAnswer | null> {
  const s = await appleStatus()
  if (!s) return null
  if (!(await ensure())) return null
  const id = ++nextId
  const wantPcc =
    opts.model === 'pcc' &&
    pccSwitchedOn() &&
    !pccRefused &&
    s.pcc === 'available' &&
    s.quota !== 'reached'
  if (!wantPcc && s.onDevice !== 'available') {
    opts.onError?.('unavailable', `on-device ${s.onDevice}`)
    return null
  }
  if (opts.signal?.aborted) return null
  const requestedFallback =
    opts.model !== 'pcc' || wantPcc
      ? undefined
      : !pccSwitchedOn()
        ? 'pcc disabled'
        : pccRefused
          ? 'pcc refused for this run'
          : s.pcc !== 'available'
            ? `pcc ${s.pcc}`
            : 'pcc quota reached'
  return new Promise<AppleAnswer | null>((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id)
      streams.delete(id)
      write({ t: 'cancel', id })
      opts.onError?.('timeout', 'no answer in time')
      resolve(null)
    }, opts.timeoutMs ?? 8000)
    const onAbort = (): void => {
      clearTimeout(timer)
      waiting.delete(id)
      streams.delete(id)
      write({ t: 'cancel', id })
      resolve(null)
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    waiting.set(id, (ev) => {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      if (ev.t !== 'done') {
        if (ev.code === 'unavailable') status = null
        opts.onError?.(String(ev.code ?? 'other'), String(ev.message ?? ''))
        return resolve(null)
      }
      const fallback = typeof ev.fallback === 'string' ? ev.fallback : requestedFallback
      // Only permanent eligibility failures disable PCC for this run; service failures can recover.
      if (fallback && /^pcc (?:notEntitled|deviceNotEligible|osTooOld)/.test(fallback))
        pccRefused = true
      if (fallback && /^pcc quota/.test(fallback)) status = null
      resolve({
        text: String(ev.text ?? ''),
        model: ev.model === 'pcc' ? 'pcc' : 'on-device',
        firstMs: Number(ev.firstMs ?? -1),
        ms: Number(ev.ms ?? -1),
        fallback
      })
    })
    if (opts.onText) streams.set(id, opts.onText)
    const sent = write({
      t: 'ask',
      id,
      prompt: wantPcc ? prompt : clipForOnDevice(prompt),
      instructions: opts.instructions,
      model: wantPcc ? 'pcc' : 'on-device',
      maxTokens: opts.maxTokens,
      temperature: opts.temperature,
      stream: !!opts.onText
    })
    if (!sent) {
      clearTimeout(timer)
      waiting.delete(id)
      resolve(null)
    }
  })
}

/** A chat's title from its excerpt, on this Mac. Null = use the agent's CLI as before. */
export async function appleTitle(prompt: string): Promise<string | null> {
  const a = await appleAsk(prompt, {
    instructions: TITLE_INSTRUCTIONS,
    // An agent's brief and report can be long: PCC's 32K context takes them whole when it is there.
    model: prompt.length > 6000 ? 'pcc' : 'on-device',
    maxTokens: 30,
    temperature: 0.2,
    timeoutMs: 8000
  })
  return cleanAppleTitle(a?.text)
}

/** The Dot's first words for a new request (an answer or what it is about to do), or null. */
export async function appleQuick(request: string): Promise<(QuickReply & { ms: number }) | null> {
  const started = Date.now()
  const answerable = mayAnswerDirectly(request)
  const a = await appleAsk(request.slice(0, 2000), {
    instructions: answerable ? QUICK_INSTRUCTIONS : DOING_INSTRUCTIONS,
    maxTokens: 120,
    temperature: 0.2,
    timeoutMs: 4000
  })
  const q = parseQuick(a?.text)
  // Belt and braces: an answer to a request it may not answer is dropped.
  if (!q || (q.kind === 'answer' && !answerable)) return null
  return { ...q, ms: Date.now() - started }
}

export function stopAppleModel(): void {
  const p = proc
  proc = null
  ready = null
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = null
  try {
    p?.kill()
  } catch {
    /* gone */
  }
}
