import { randomUUID } from 'crypto'
import { clearBrowserPreference, noteBuiltinBrowserChoice } from './browser-ask'
import { browserProfileOwner, browserProfileOwnerGone } from './browser-profile-owner'
import { bareAddress, bareText, hasLogin } from '../shared/bare-address'
import {
  CLOUDFLARE_COOKIE,
  checkNeedsPerson,
  isCloudflareChallenge,
  isEmbeddedCheck,
  isGoogleSignIn,
  isGoogleSignInRejected,
  LOOK_AT_CHECK,
  sessionCookieTime,
  signInRetryUrl,
  setHandsOff
} from './google-signin'
import { namesIncognito } from './incognito-ids'
import { spawn, ChildProcess, execFile, execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'fs'
import type { Readable, Writable } from 'stream'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { app, dialog, ipcMain, WebContents } from 'electron'
import { kvByPrefix, kvDel, kvGet, kvSet, DESKTOP_WORKSPACE_ID } from './store'
import { broadcastToWindows, workspaceIdFromPane } from './util'
import { AGENT_BROWSER_KEY, agentBrowserOf } from '../shared/link-open'

/** A test run (COVE_E2E_QUIET): no window on the person's screen, and their login keychain left alone. */
const QUIET_ARGS = ['--headless=new', '--use-mock-keychain', '--password-store=basic']

/**
 * A project can have its agent browse in the user's real Brave or Chrome
 * instead of the built-in pane — for Google sign-in, extensions, a password
 * manager, and sites that turn embedded browsers away.
 *
 * Superagent starts that browser itself, with remote control switched on and a
 * profile of its own under the app's data folder: the user signs in there once.
 * Their everyday profile is never touched (recent Chromium refuses remote
 * control on it anyway). The agent's browser tools speak the same Chrome
 * protocol (CDP) either way — see automation.ts's PageDriver — so only where
 * the commands go changes.
 */

export type BrowserId = 'builtin' | 'brave' | 'chrome' | 'edge'

const APPS: {
  id: Exclude<BrowserId, 'builtin'>
  name: string
  bundle: string
  binary: string
  /** How macOS names it as the default browser. */
  bundleId: string
}[] = [
  {
    id: 'brave',
    name: 'Brave',
    bundle: 'Brave Browser.app',
    binary: 'Brave Browser',
    bundleId: 'com.brave.browser'
  },
  {
    id: 'chrome',
    name: 'Chrome',
    bundle: 'Google Chrome.app',
    binary: 'Google Chrome',
    bundleId: 'com.google.chrome'
  },
  {
    id: 'edge',
    name: 'Edge',
    bundle: 'Microsoft Edge.app',
    binary: 'Microsoft Edge',
    bundleId: 'com.microsoft.edgemac'
  }
]

/** Where each browser installs on Windows: per machine (Program Files) or per user (LocalAppData). */
export function windowsBrowserCandidates(id: BrowserId, env: NodeJS.ProcessEnv): string[] {
  const rel: Record<string, string> = {
    brave: 'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    chrome: 'Google\\Chrome\\Application\\chrome.exe',
    edge: 'Microsoft\\Edge\\Application\\msedge.exe'
  }
  const r = rel[id]
  if (!r) return []
  return [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
    .filter((d): d is string => !!d)
    .map((d) => `${d.replace(/[\\/]+$/, '')}\\${r}`)
}

function windowsBrowserPath(id: BrowserId): string | null {
  return windowsBrowserCandidates(id, process.env).find((p) => existsSync(p)) ?? null
}

function executablePath(id: BrowserId): string | null {
  const a = APPS.find((x) => x.id === id)
  if (!a) return null
  // COVE_E2E_BROWSER_DIR: a folder holding a browser that is not installed, so
  // a test can run against, say, Chrome on a Mac that only has Brave.
  const extra = process.env.COVE_E2E_BROWSER_DIR
  if (process.platform === 'win32') return windowsBrowserPath(id)
  for (const dir of [...(extra ? [extra] : []), '/Applications', join(homedir(), 'Applications')]) {
    const p = join(dir, a.bundle, 'Contents', 'MacOS', a.binary)
    if (existsSync(p)) return p
  }
  return null
}

/** The browsers a project can pick: the built-in one, plus what's installed. */
export function installedBrowsers(): { id: BrowserId; name: string }[] {
  return [
    { id: 'builtin', name: 'Superagent' },
    ...APPS.filter((a) => executablePath(a.id)).map((a) => ({ id: a.id, name: a.name }))
  ]
}

const icons = new Map<BrowserId, string>()
/** Superagent's own icon file, handed over at registration (see index.ts). */
let ownIcon: string | undefined
const asDataUrl = (png: string): string =>
  `data:image/png;base64,${readFileSync(png).toString('base64')}`

/**
 * Each app's own icon for the picker, read from its bundle's .icns (macOS's
 * icon lookup answered with the generic app icon); Superagent's own for the
 * built-in browser. '' when it can't be read — the row shows its name alone.
 */
function browserIcon(id: BrowserId): string {
  const cached = icons.get(id)
  if (cached !== undefined) return cached
  let url = ''
  try {
    if (id === 'builtin') {
      if (ownIcon && existsSync(ownIcon)) url = asDataUrl(ownIcon)
    } else {
      const exe = executablePath(id)
      if (exe) {
        const contents = join(exe, '..', '..')
        const name = execFileSync(
          'plutil',
          ['-extract', 'CFBundleIconFile', 'raw', join(contents, 'Info.plist')],
          { encoding: 'utf8', timeout: 2000 }
        ).trim()
        const icns = join(contents, 'Resources', name.endsWith('.icns') ? name : `${name}.icns`)
        const out = join(mkdtempSync(join(tmpdir(), 'sa-icon-')), 'icon.png')
        execFileSync('sips', ['-s', 'format', 'png', '-Z', '64', icns, '--out', out], {
          timeout: 5000
        })
        url = asDataUrl(out)
        rmSync(join(out, '..'), { recursive: true, force: true })
      }
    }
  } catch {
    // no icon
  }
  icons.set(id, url)
  return url
}

export function browserName(id: BrowserId): string {
  return id === 'builtin' ? 'Superagent' : (APPS.find((a) => a.id === id)?.name ?? id)
}

/**
 * The browser is chosen per conversation, keyed by its pane ("project::chat").
 * It used to be per project, so switching one chat to Brave — or its agent
 * calling browser_use — switched every other chat in that project too,
 * including all of the standalone Chats, which share one project. A
 * conversation that never chose starts on the built-in browser.
 */
const kvKey = (scope: string): string => `browser:${scope}`

/** A conversation's browser scope: its pane id, or the project's for no chat. */
export function browserScope(workspaceId: string, chatId?: string | null): string {
  return chatId ? `${workspaceId}::${chatId}` : workspaceId
}

/**
 * This conversation's pick — the built-in browser unless it chose one still
 * installed. A conversation that never chose starts where Settings → General →
 * "Agents use" says: the Superagent browser by default (the person, 2026-12-01:
 * "default should be superagent browser"), their own browser only if they set
 * "My browser".
 */
export function browserFor(scope: string): BrowserId {
  // Whatever was picked or set: the person's own browser would keep what an incognito chat opens.
  if (namesIncognito(scope)) return 'builtin'
  const v = kvGet(kvKey(scope)) as BrowserId | undefined
  if (v === undefined && agentBrowserOf(kvGet(AGENT_BROWSER_KEY)) === 'yours')
    return yourBrowserCached() ?? 'builtin'
  return v && v !== 'builtin' && executablePath(v) ? v : 'builtin'
}

/**
 * Once per Mac: every conversation's stored Brave / Chrome / Edge pick goes back to the default,
 * so existing chats get the new default too, not only new ones (the person, 2026-12-01: "default
 * should be superagent browser"; agents' Brave was at 1.8 GB). Most picks were left by builds
 * before the agent asked first (browser-ask.ts) and stayed for good: 23 conversations on the
 * person's Mac. An agent that needs their logins asks again, one tap. With "Agents use: My
 * browser" set nothing is reset. Returns how many picks went.
 */
export const BROWSER_RESET_KEY = 'migrated.browserDefault-2026-12'
export function resetBrowserPicksOnce(): number {
  if (kvGet(BROWSER_RESET_KEY)) return 0
  let n = 0
  if (agentBrowserOf(kvGet(AGENT_BROWSER_KEY)) !== 'yours')
    for (const [key, value] of kvByPrefix('browser:'))
      if (value !== 'builtin') {
        kvDel(key)
        n++
      }
  kvSet(BROWSER_RESET_KEY, String(Date.now()))
  return n
}

/** yourBrowser() reads a plist: browserFor runs on every tool call, so keep the answer a minute. */
let yoursCache: { at: number; id: ReturnType<typeof yourBrowser> } | null = null
function yourBrowserCached(): ReturnType<typeof yourBrowser> {
  if (!yoursCache || Date.now() - yoursCache.at > 60_000)
    yoursCache = { at: Date.now(), id: yourBrowser() }
  return yoursCache.id
}

/** The Mac's default browser's bundle id (lowercased), or null for Safari or unset. */
function macDefaultBrowser(): string | null {
  try {
    const plist = join(
      homedir(),
      'Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist'
    )
    const json = execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], {
      encoding: 'utf8',
      timeout: 2000
    })
    const handlers =
      (JSON.parse(json) as { LSHandlers?: Record<string, string>[] }).LSHandlers ?? []
    const https = handlers.find((h) => h.LSHandlerURLScheme === 'https')
    return https?.LSHandlerRoleAll?.toLowerCase() ?? null
  } catch {
    return null
  }
}

/**
 * The user's real browser, for when the agent needs one without being told
 * which: the Mac's default if Superagent can drive it, else the first of
 * Brave, Chrome and Edge that's installed. Null when none is.
 */
export function yourBrowser(): Exclude<BrowserId, 'builtin'> | null {
  const installed = APPS.filter((a) => executablePath(a.id))
  const dflt = macDefaultBrowser()
  return (installed.find((a) => a.bundleId === dflt) ?? installed[0])?.id ?? null
}

/** What an incognito chat hears when it asks for the person's browser. */
export const INCOGNITO_BROWSER = 'An incognito chat only uses its own browser, inside Superagent.'

/**
 * Point a project's browser tools at `id` — the pill, and the agent's
 * browser_use. `open` also launches it and brings its window forward, which is
 * where the user signs in the first time.
 */
export async function switchBrowser(
  scope: string,
  id: BrowserId,
  opts: { open?: boolean; userInitiated?: boolean } = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (id !== 'builtin' && namesIncognito(scope)) return { ok: false, error: INCOGNITO_BROWSER }
  if (!installedBrowsers().some((b) => b.id === id)) return { ok: false, error: 'Not installed' }
  const changed = browserFor(scope) !== id
  setBrowserFor(scope, id)
  if (opts.userInitiated) {
    allowBrowserReopen(id)
    const chatId = scope.split('::')[1] ?? scope
    if (id === 'builtin') noteBuiltinBrowserChoice(chatId)
    else clearBrowserPreference(chatId)
  }
  if (changed) forgetExternalPages(scope)
  broadcastToWindows('browsers:changed', { scope, id })
  if (id === 'builtin' || !opts.open) return { ok: true }
  try {
    await ensureRunning(id)
    // The project's panes were already showing (and waiting) when the browser
    // came up: fill them now.
    for (const paneId of watchers.keys())
      if (inScope(paneId, scope)) void adoptTab(paneId).catch(() => undefined)
    await showBrowserWindow(id)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

const selectionVersions = new Map<string, number>()
export function browserSelectionVersion(scope: string): number { return selectionVersions.get(scope) ?? 0 }
export function setBrowserFor(scope: string, id: BrowserId): void {
  selectionVersions.set(scope, browserSelectionVersion(scope) + 1)
  kvSet(kvKey(scope), id)
}

/** The conversation a pane belongs to: "project::chat", whatever tab id follows. */
export function scopeOfPane(paneId: string): string {
  return paneId.split('::').slice(0, 2).join('::')
}

/** A pane belongs to a scope: its own conversation's, or every pane of a bare project. */
function inScope(paneId: string, scope: string): boolean {
  return scope.includes('::')
    ? scopeOfPane(paneId) === scope
    : workspaceIdFromPane(paneId) === scope
}

/**
 * Which browser a pane's tools drive. Routines run offscreen on the built-in
 * browser, and the Computer's own chat drives the desktop's browser — both stay
 * as they are.
 */
export function externalBrowserForPane(paneId: string): BrowserId | null {
  if (paneId.endsWith('::routine')) return null
  const ws = workspaceIdFromPane(paneId)
  if (ws === DESKTOP_WORKSPACE_ID) return null
  const id = browserFor(scopeOfPane(paneId))
  return id === 'builtin' ? null : id
}

/**
 * Whether a browser's target list shows developer tools open anywhere. Checked on
 * real Brave (2026-12-07): open DevTools are a `page` target at
 * devtools://devtools/bundled/…, listed with and without `filter: [{}]`.
 */
export function devtoolsIn(targets: { url: string }[]): boolean {
  return targets.some((t) => /^(chrome-)?devtools:\/\//.test(t.url))
}

// --- Running the browser ----------------------------------------------------
//
// Remote control goes over a private pipe (--remote-debugging-pipe): two file
// descriptors only Superagent holds. A debugging *port* would let any program
// on the Mac drive this profile — its cookies and signed-in sessions included,
// which is why Chrome stopped allowing it on everyday profiles. With a pipe the
// browser listens on nothing, and it quits by itself if Superagent goes away.

type Listener = (method: string, params: Record<string, unknown>, sessionId?: string) => void

/** How long any one command to the browser may take before it counts as lost. */
const CDP_TIMEOUT_MS = 30_000

/** One running browser, spoken to over its pipe (NUL-delimited JSON, CDP). */
export class BrowserConnection {
  private seq = 0
  private buf = ''
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private listeners = new Set<Listener>()
  closed = false
  /** Every tab open in this browser, in the order they were opened (see watchTabs). */
  readonly tabs = new Map<string, { title: string; url: string }>()
  /** Tabs we opened. Only these are ever cleared: in the person's own, Back is theirs. */
  readonly ours = new Set<string>()
  /** Tabs that had an address with a login in them since they were last cleared. No agent reads anything there. */
  readonly withLogin = new Set<string>()
  /** Told when a tab comes to such an address: what was written down of it can have the login in it. */
  readonly onLogin = new Set<(targetId: string) => void>()
  cameWithLogin(targetId: string): void {
    if (this.withLogin.has(targetId)) return
    this.withLogin.add(targetId)
    for (const f of [...this.onLogin]) f(targetId)
  }
  /** A tab has been open at some point: with none left, the user closed the last window. */
  hadTabs = false
  /** Superagent closed the last tab itself (closeExternalTab): empty is then expected. */
  ownClose = false

  constructor(readonly proc: ChildProcess) {
    const incoming = proc.stdio[4] as Readable
    incoming.on('data', (chunk: Buffer) => {
      this.buf += chunk.toString('utf8')
      let i: number
      while ((i = this.buf.indexOf('\0')) >= 0) {
        const raw = this.buf.slice(0, i)
        this.buf = this.buf.slice(i + 1)
        let msg: {
          id?: number
          result?: unknown
          error?: { message: string }
          method?: string
          params?: Record<string, unknown>
          sessionId?: string
        }
        try {
          msg = JSON.parse(raw)
        } catch {
          continue
        }
        if (msg.id !== undefined) {
          const w = this.waiting.get(msg.id)
          this.waiting.delete(msg.id)
          if (msg.error) w?.reject(new Error(msg.error.message))
          else w?.resolve(msg.result)
        } else if (msg.method) {
          for (const l of this.listeners) l(msg.method, msg.params ?? {}, msg.sessionId)
        }
      }
    })
    const end = (): void => {
      if (this.closed) return
      this.closed = true
      for (const w of this.waiting.values()) w.reject(new Error('The browser closed.'))
      this.waiting.clear()
    }
    incoming.on('close', end)
    proc.once('exit', end)
    proc.once('error', end)
    ;(proc.stdio[3] as Writable).on('error', end)
  }

  send<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error('The browser closed.'))
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      // Never wait for ever: a browser busy starting up or restoring its tabs
      // can leave a command unanswered, and the agent's step hung with it
      // ("Working 182s" and counting). An error it can retry instead.
      const timer = setTimeout(() => {
        if (!this.waiting.delete(id)) return
        reject(new Error(`The browser didn't answer (${method}). Try the step again.`))
      }, CDP_TIMEOUT_MS)
      this.waiting.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          ;(resolve as (v: unknown) => void)(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        }
      })
      ;(this.proc.stdio[3] as Writable).write(
        JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0'
      )
    })
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

const running = new Map<BrowserId, BrowserConnection>()
/** Opened for the user to sign in, with no remote control — see signInYourself. */
const signingIn = new Map<BrowserId, ChildProcess | null>()
const signInWindows = new Map<BrowserId, { id: string; doneScope?: string }>()
/** Only an agent-requested sign-in belongs to a chat; manual windows have no owner. */
const signInOwners = new Map<BrowserId, { scope: string; token: symbol }>()

/** Sign-in windows told to end before they had opened. */
const endedEarly = new Set<BrowserId>()

/** How long an agent's browser step waits for the user to finish signing in. */
const signInWaitMs = (): number => (process.env.COVE_E2E_QUIET === '1' ? 1500 : 120_000)
/** How often the profile is checked for a finished sign-in. */
const SIGNED_IN_POLL_MS = 3000
/**
 * The browser writes cookies to disk at most 30 seconds after they change, and
 * closing it before then loses them — a sign-in made just before would be gone.
 * So a sign-in window is closed only once the profile has been saved since it
 * was told to finish (or this long has passed, which covers everything).
 */
const COOKIE_SAVE_MS = 31_000
/** Nobody finished and nobody came back: hand the browser back anyway. */
const SIGN_IN_IDLE_MS = 10 * 60_000
/**
 * How many real windows a process has on screen — a browser window, not a menu,
 * a tooltip, or the hidden one the browser keeps for itself. On a Mac closing a browser's last window doesn't quit it, so this is
 * how Superagent sees the user close the sign-in window. Read from the system's
 * window list (no permission needed); null when it can't be read.
 */
export function windowCount(pid: number): Promise<number | null> {
  const script = `ObjC.import('CoreGraphics'); ObjC.import('Foundation');
    const arr = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll | $.kCGWindowListExcludeDesktopElements, 0));
    let n = 0;
    for (let i = 0; i < arr.count; i++) {
      const d = arr.objectAtIndex(i);
      if (ObjC.unwrap(d.objectForKey('kCGWindowOwnerPID')) !== ${Number(pid)}) continue;
      if (ObjC.unwrap(d.objectForKey('kCGWindowLayer')) !== 0) continue;
      // On screen only: the browser keeps a hidden window of its own that never goes.
      if (!ObjC.unwrap(d.objectForKey('kCGWindowIsOnscreen'))) continue;
      const b = ObjC.unwrap(d.objectForKey('kCGWindowBounds'));
      if (b && ObjC.unwrap(b.Height) > 200 && ObjC.unwrap(b.Width) > 200) n++;
    }
    n`
  return new Promise((resolve) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', script], { timeout: 5000 }, (err, out) => {
      const n = Number(String(out).trim())
      resolve(err || !Number.isFinite(n) ? null : n)
    })
  })
}

/** How each open sign-in window is told to finish (see finishSignIn). */
const finishers = new Map<BrowserId, (why: string) => void>()

/**
 * Open the agent's profile of a browser with remote control OFF, for the user
 * to sign in. Google refuses sign-in in any browser it can tell is remote
 * controlled ("This browser or app may not be secure"), but only at sign-in:
 * the session it leaves in the profile keeps working once the agent drives it
 * again.
 *
 * With `cookieNames: []` (any other site: no cookie is known to mean "signed in") it does not watch
 * the cookies: it ends the other ways below.
 *
 * Ends by itself — the user should never have to close a window to get the
 * agent going again. It finishes when the sign-in shows in the profile's
 * cookies (made or refreshed), when the user replies in the chat that requested it
 * (manual sign-ins ignore chat messages and the agent's idle timeout), after ten
 * minutes for an agent-requested sign-in, or from
 * the pane's "I'm signed in". Quitting the browser by hand ends it too. Resolves when it's gone.
 */
export async function signInYourself(
  id: BrowserId,
  url = 'https://accounts.google.com',
  opts: {
    requestedByScope?: string
    /** Manual window origin, without allowing chat messages to finish it. */
    openedByScope?: string
    requestToken?: symbol
    cookieHost?: string
    cookieNames?: readonly string[]
    saveMs?: number
    idleMs?: number
  } = {}
): Promise<void> {
  const bin = executablePath(id)
  if (!bin) throw new Error(`${browserName(id)} isn't installed.`)
  if (signingIn.has(id)) return
  const failure = startupFailures.get(id)
  if (failure) throw failure
  // Claimed before the agent's copy is closed: an agent step landing in that
  // gap would otherwise start it again and take the profile back.
  signingIn.set(id, null)
  if (opts.requestedByScope) signInOwners.set(id, { scope: opts.requestedByScope, token: opts.requestToken ?? Symbol() })
  else signInOwners.delete(id)
  endedEarly.delete(id)
  const controlled = running.get(id)
  if (controlled) signInHandovers.add(controlled)
  try {
    await stopBrowser(id)
  } catch (err) {
    signingIn.delete(id)
    signInOwners.delete(id)
    endedEarly.delete(id)
    throw err
  }
  // Told to end while the agent's copy was still closing: nothing opens.
  if (endedEarly.delete(id)) {
    signingIn.delete(id)
    signInOwners.delete(id)
    return
  }
  let cookies: string
  let before: bigint
  const watched = opts.cookieNames?.length !== 0
  const cookieTime = (): bigint =>
    watched ? sessionCookieTime(cookies, opts.cookieHost, opts.cookieNames) : 0n
  let proc: ChildProcess
  try {
    const profile = profileDir(id)
    mkdirSync(profile, { recursive: true })
    cookies = join(profile, 'Default')
    before = cookieTime()
    proc = spawn(
      bin,
      [
        ...(process.env.COVE_E2E_QUIET === '1' ? QUIET_ARGS : []),
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        // Every program on the Mac can read this line: the person signs in by hand.
        bareAddress(url)
      ],
      { stdio: 'ignore', detached: true }
    )
  } catch (err) {
    signingIn.delete(id)
    signInOwners.delete(id)
    endedEarly.delete(id)
    throw err
  }
  signingIn.set(id, proc)
  const windowId = randomUUID()
  const doneScope = opts.requestedByScope ?? opts.openedByScope
  signInWindows.set(id, { id: windowId, doneScope })
  const say = (state: 'signing-in' | 'signed-in' | 'off'): void =>
    broadcastToWindows('browsers:signing-in', {
      name: browserName(id),
      windowId,
      requestedByScope: opts.requestedByScope,
      doneScope,
      on: state !== 'off',
      signedIn: state === 'signed-in',
      byHand: !watched
    })
  say('signing-in')
  const savedAt = (): number => {
    try {
      return statSync(join(cookies, 'Cookies')).mtimeMs
    } catch {
      return 0
    }
  }
  let finishing = false
  let wait: ReturnType<typeof setInterval> | null = null
  let cap: ReturnType<typeof setTimeout> | null = null
  /** `saved`: the sign-in is already on disk (we read it there), so no wait for a save. */
  const finish = (saved = false): void => {
    if (finishing || signingIn.get(id) !== proc) return
    finishing = true
    say('signed-in')
    const from = Date.now()
    const done = (): void => {
      if (wait) clearInterval(wait)
      if (cap) clearTimeout(cap)
      proc.kill('SIGTERM')
    }
    // Saved since we were told: nothing of the sign-in is left in memory.
    wait = setInterval(() => {
      if (savedAt() > from) done()
    }, 1000)
    cap = setTimeout(done, saved ? 3000 : (opts.saveMs ?? COOKIE_SAVE_MS))
  }
  finishers.set(id, () => finish())
  // Its windows: once there has been one and there are none (twice running, so
  // a window being swapped doesn't count), the user closed it.
  let hadWindow = false
  let noneSeen = 0
  let polling = false
  const poll = setInterval(() => {
    if (cookieTime() > before) return finish(true)
    if (polling || !proc.pid) return
    polling = true
    void windowCount(proc.pid).then((n) => {
      polling = false
      if (n === null) return
      if (n > 0) {
        hadWindow = true
        noneSeen = 0
      } else if (hadWindow && ++noneSeen >= 2) finish()
    })
  }, SIGNED_IN_POLL_MS)
  const idle = opts.requestedByScope ? setTimeout(finish, opts.idleMs ?? SIGN_IN_IDLE_MS) : null
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      clearInterval(poll)
      if (idle) clearTimeout(idle)
      if (wait) clearInterval(wait)
      if (cap) clearTimeout(cap)
      // An old process can emit both error and exit; it cannot clear a newer claim.
      if (signingIn.get(id) === proc) {
        finishers.delete(id)
        signingIn.delete(id)
        signInOwners.delete(id)
        signInWindows.delete(id)
        endedEarly.delete(id)
        say('off')
      }
    }
    proc.once('exit', () => {
      cleanup()
      resolve()
    })
    proc.once('error', (err) => {
      cleanup()
      reject(err)
    })
  })
}

/**
 * The user is done with the sign-in window, or back in Superagent: close it
 * (once its cookies are saved) and give the browser back to the agent.
 * All of them when no browser is named. False when none was open.
 */
export function finishSignIn(id?: BrowserId): boolean {
  const ids = id ? [id] : [...finishers.keys()]
  if (id && signingIn.get(id) === null) endedEarly.add(id)
  for (const b of ids) finishers.get(b)?.('')
  return ids.some((b) => finishers.has(b))
}

/** A human message can finish only the sign-in requested by this conversation. */
export function finishSignInForChat(scope: string): void {
  for (const [id, owner] of signInOwners) {
    if (owner.scope === scope) finishSignIn(id)
  }
}

/** A card may finish only the exact attempt it opened, in its own conversation. */
function finishRequestedSignIn(id: BrowserId, scope: string, token: symbol): void {
  const owner = signInOwners.get(id)
  if (owner?.scope === scope && owner.token === token) finishSignIn(id)
}

/** Close a sign-in window Superagent opened (on quit, or from the pane). */
export function endSignIn(id: BrowserId): void {
  if (signingIn.get(id) === null) endedEarly.add(id)
  signingIn.get(id)?.kill('SIGTERM')
}

/** Where the agent's copy of a browser keeps its profile — never the user's own. */
export function profileDir(id: BrowserId): string {
  return join(app.getPath('userData'), 'browsers', id)
}

/**
 * Quit the agent's copy of a browser and wait until it has: its profile's files
 * are only safe to change once it's gone. True if it was running.
 */
export async function stopBrowser(id: BrowserId): Promise<boolean> {
  const conn = running.get(id)
  if (!conn || conn.closed || conn.proc.exitCode !== null) return false
  running.delete(id)
  await new Promise<void>((resolve) => {
    const kill = setTimeout(() => conn.proc.kill('SIGKILL'), 10_000)
    conn.proc.once('exit', () => {
      clearTimeout(kill)
      resolve()
    })
    // Asked to close, it saves its cookies first; SIGTERM alone lost the last
    // ~30 seconds of them (a sign-in made just before). SIGTERM if it won't.
    conn.send('Browser.close').catch(() => conn.proc.kill('SIGTERM'))
  })
  return true
}

/**
 * Browsers the USER closed (quit them, or closed their last window) while an agent
 * had them. An agent step that needed the browser used to start it again at once,
 * so closing it was undone within seconds, over and over. Now a closed browser
 * stays closed until the user asks for it (a message to the agent, Open window,
 * choosing the browser) — see allowBrowserReopen. In a test run it is ignored.
 */
const closedByUser = new Map<BrowserId, number>()
const starting = new Map<BrowserId, Promise<BrowserConnection>>()
const startupFailures = new Map<BrowserId, Error>()
const failedOwners = new Map<BrowserId, string>()
// Shared across chats and both agent/Conductor entry points. Two retries, then a person must act.
const retryBudget = new Map<BrowserId, { used: number; failedAt: number }>()
const RETRY_PAUSES = [5_000, 30_000]
const readyConnections = new WeakSet<BrowserConnection>()
const watchedConnections = new WeakSet<BrowserConnection>()
/** Connections intentionally stopped to give the profile to the person. */
const signInHandovers = new WeakSet<BrowserConnection>()

/** The user is back and asking: agents may open their browser again. */
export function allowBrowserReopen(id?: BrowserId): void {
  if (id) {
    closedByUser.delete(id)
    // An explicit browser choice can retry; an unrelated user message cannot.
    startupFailures.delete(id)
    failedOwners.delete(id)
    retryBudget.delete(id)
  } else closedByUser.clear()
}

/** An explicit agent switch gets a bounded retry; ordinary browser steps never clear failures. */
export async function retryBrowserForAgent(id: BrowserId): Promise<boolean> {
  if (closedByUser.has(id)) throw userClosedError(id)
  if (signingIn.has(id)) throw new Error(`${browserName(id)} is open for sign-in. Wait for the person to finish.`)
  const pending = starting.get(id)
  if (pending) { await pending; return true }
  if (!startupFailures.has(id)) return false
  if (startupFailures.has(id)) {
    const budget = retryBudget.get(id) ?? { used: 0, failedAt: Date.now() }
    if (budget.used >= RETRY_PAUSES.length)
      throw new Error(`${browserName(id)} still cannot start after two retries. Retries are stopped. Ask the person to resolve any browser dialog or quit the earlier Superagent browser window, then ask for the browser by name in this chat or click it in the Browser setting.`)
    const remaining = RETRY_PAUSES[budget.used] - (Date.now() - budget.failedAt)
    if (remaining > 0)
      throw new Error(`${browserName(id)} is paused after a failed start. Wait ${Math.ceil(remaining / 1000)} seconds before calling browser_use again.`)
    // Reserve synchronously before awaiting: 20 chats cannot each buy a launch.
    budget.used++
    retryBudget.set(id, budget)
    startupFailures.delete(id)
    failedOwners.delete(id)
  }
  await ensureRunning(id)
  return true
}

function rememberStartupFailure(id: BrowserId, error: Error, owner?: string | null): void {
  startupFailures.set(id, error)
  const budget = retryBudget.get(id) ?? { used: 0, failedAt: 0 }
  budget.failedAt = Date.now()
  retryBudget.set(id, budget)
  if (owner) failedOwners.set(id, owner)
}

function userClosedError(id: BrowserId): Error {
  return new Error(
    `The user closed ${browserName(id)}. Do not open it again by yourself: tell them what you ` +
      'were about to do in it and ask whether to go on. It is available again when they ask for it by name in this chat or click it in the Browser setting.'
  )
}

/** Start the browser with its Superagent profile (or reuse it), and return its connection. */
export async function ensureRunning(id: BrowserId): Promise<BrowserConnection> {
  const pending = starting.get(id)
  if (pending) return pending
  const failure = startupFailures.get(id)
  if (failure) {
    // One automatic recovery only when a positively identified earlier holder has gone.
    // An ambiguous/missing lock never grants repeated attempts after a generic failure.
    const owner = failedOwners.get(id)
    if (!owner || !browserProfileOwnerGone(owner)) throw failure
    failedOwners.delete(id)
    startupFailures.delete(id)
  }
  const attempt = startBrowser(id)
  starting.set(id, attempt)
  try {
    return await attempt
  } finally {
    starting.delete(id)
  }
}

async function startBrowser(id: BrowserId): Promise<BrowserConnection> {
  const existing = running.get(id)
  if (existing && !existing.closed) {
    // Alive, but every window of it was closed by hand: it is closed, not waiting for a new tab.
    if (
      process.env.COVE_E2E_QUIET !== '1' &&
      existing.hadTabs &&
      existing.tabs.size === 0 &&
      !existing.ownClose
    ) {
      closedByUser.set(id, Date.now())
      void stopBrowser(id).catch(() => undefined)
      throw userClosedError(id)
    }
    return readyConnections.has(existing) ? existing : waitForBrowser(id, existing)
  }
  if (closedByUser.has(id) && process.env.COVE_E2E_QUIET !== '1') throw userClosedError(id)
  // The user is signing in (signInYourself): wait for them rather than fail —
  // an agent told "try again later" tried again at once, over and over.
  const waitUntil = Date.now() + signInWaitMs()
  while (signingIn.has(id) && Date.now() < waitUntil) await new Promise((r) => setTimeout(r, 500))
  if (signingIn.has(id))
    throw new Error(
      `The user is still signing in to ${browserName(id)} in its own window. You get the ` +
        'browser back once they are through (or reply in the chat that requested this sign-in). Ask ' +
        'them to finish signing in there, then wait for their reply before trying again.'
    )
  const again = running.get(id)
  if (again && !again.closed) return again
  const bin = executablePath(id)
  if (!bin) throw new Error(`${browserName(id)} isn't installed.`)
  const profile = profileDir(id)
  const owner = browserProfileOwner(profile)
  if (owner) {
    const error = new Error(`${browserName(id)} is already running with Superagent's browser profile, but this session cannot connect to it. Quit that earlier browser window when you are ready; Superagent will try once after it closes. Your everyday browser is separate.`)
    rememberStartupFailure(id, error, owner)
    throw error
  }
  mkdirSync(profile, { recursive: true })
  const proc = spawn(
    bin,
    [
      '--remote-debugging-pipe',
      // Keep drawing when the window is covered or the tab is in the
      // background. A browser stops painting what it thinks nobody can see —
      // Brave behind Superagent's own window — and then a screenshot or the
      // pane's live view waits for a frame that never comes: the agent's step
      // hung ("Working 511s"). The flags every automation tool starts with.
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      // Quiet tests: the same browser, with no window on the user's screen.
      ...(process.env.COVE_E2E_QUIET === '1' ? QUIET_ARGS : []),
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      // It starts with no window: one opened at launch comes to the front and takes the keyboard
      // from whatever the person is typing in. openBehind makes the first one instead.
      '--no-startup-window'
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: true }
  )
  const conn = new BrowserConnection(proc)
  running.set(id, conn)
  proc.once('exit', () => {
    // Still registered: nobody here asked it to stop (stopBrowser and quitting
    // take it off the list first), so the user quit it, or it died.
    if (running.get(id) === conn) {
      running.delete(id)
      if (conn.hadTabs && process.env.COVE_E2E_QUIET !== '1') closedByUser.set(id, Date.now())
    }
  })
  return waitForBrowser(id, conn)
}

async function waitForBrowser(id: BrowserId, conn: BrowserConnection): Promise<BrowserConnection> {
  // Ready when it answers and has its first tab: it starts with no window, so a
  // dialog can still hold it, or it can quit, between the two. If this profile is already open in a copy of the
  // browser started some other way, ours hands over to it and exits at once.
  let timer: ReturnType<typeof setTimeout> | undefined
  let gaveUp = false
  const start = async (): Promise<boolean> => {
    await conn.send('Browser.getVersion')
    if (gaveUp) return false
    if (!watchedConnections.has(conn)) {
      watchedConnections.add(conn)
      watchTabs(id, conn)
    }
    // A retry may find the tab an earlier attempt asked for.
    if (!conn.tabs.size) await openBehind(conn)
    return true
  }
  const ready = await Promise.race([
    start().catch(() => false),
    new Promise<boolean>((r) => {
      timer = setTimeout(() => {
        gaveUp = true
        r(false)
      }, 15_000)
    })
  ]).finally(() => clearTimeout(timer))
  if (!ready) {
    if (signInHandovers.has(conn))
      throw new Error(
        `${browserName(id)} is being handed over for sign-in. Wait for sign-in to finish.`
      )
    // A native dialog may be holding startup. Leave the browser and its profile
    // alone, and don't let tool retries launch it repeatedly if it exits.
    const error = new Error(
      `${browserName(id)} didn't answer during startup. Automatic retries are paused. ` +
        'Resolve any browser dialog or quit an earlier Superagent browser window, then ask for the browser by name in this chat or click it in the Browser setting. ' +
        'An explicit browser_use can retry twice, with a pause; ordinary browser steps stay paused.'
    )
    rememberStartupFailure(id, error, conn.closed ? browserProfileOwner(profileDir(id)) : undefined)
    throw error
  }
  readyConnections.add(conn)
  retryBudget.delete(id)
  failedOwners.delete(id)
  return conn
}

/**
 * A blank tab for an agent, behind whatever the person is in: Chromium shows a window for a
 * `background` target without activating it. Only showBrowserWindow brings one forward, and only
 * because the person asked.
 */
async function openBehind(conn: BrowserConnection): Promise<string> {
  const windows = [...conn.tabs.keys()].length
  const { targetId } = await conn.send<{ targetId: string }>('Target.createTarget', {
    url: 'about:blank',
    background: true,
    ...(windows ? {} : { newWindow: true })
  })
  conn.ours.add(targetId)
  return targetId
}

/**
 * Follow every tab in the browser, the user's own included: the agent can list
 * them and move to one (externalTabs), and a Google sign-in turned away in any
 * of them reopens the browser without remote control (signInYourself).
 *
 * Watched for the whole browser rather than per tab. Google's sign-in moves
 * between its pages without loading one (history.pushState), which a tab's
 * Page.frameNavigated never reports; and the tab it happens in is often one
 * the user opened themselves, which the agent isn't attached to at all.
 */
function watchTabs(id: BrowserId, conn: BrowserConnection): void {
  // Only a tab ARRIVING at the refusal counts. The browser restores its tabs
  // when it starts, the refused page among them, and reacting to a page that
  // was already there handed the browser straight back to the user, for ever.
  const refused = new Set<string>()
  conn.on((method, params) => {
    if (method === 'Target.targetDestroyed') {
      conn.tabs.delete(String(params.targetId))
      conn.ours.delete(String(params.targetId))
      conn.withLogin.delete(String(params.targetId))
      stuckTabs.delete(String(params.targetId))
      refused.delete(String(params.targetId))
      return
    }
    if (method !== 'Target.targetInfoChanged' && method !== 'Target.targetCreated') return
    const info = params.targetInfo as
      | { targetId?: string; type?: string; url?: string; title?: string; parentFrameId?: string }
      | undefined
    // A check inside a page is a frame of its own; a page's main frame has the page's id.
    if (info?.type === 'iframe' && info.parentFrameId && isEmbeddedCheck(info.url ?? ''))
      watchEmbeddedCheck(id, conn, info.parentFrameId)
    if (!info?.targetId || info.type !== 'page') return
    const url = info.url ?? ''
    if (hasLogin(url)) conn.cameWithLogin(info.targetId)
    // The browser's own pages (DevTools, extension pages) aren't tabs to offer.
    if (/^(devtools|chrome-extension):/.test(url)) conn.tabs.delete(info.targetId)
    else {
      conn.tabs.set(info.targetId, { title: info.title ?? '', url })
      conn.hadTabs = true
      conn.ownClose = false
    }
    if (stuckTabs.has(info.targetId) && stuckTabs.get(info.targetId) !== url)
      stuckTabs.delete(info.targetId)
    const now = isGoogleSignInRejected(url)
    const was = refused.has(info.targetId)
    if (now) refused.add(info.targetId)
    else refused.delete(info.targetId)
    if (now && !was && method === 'Target.targetInfoChanged')
      handOver(id, info.targetId, signInRetryUrl(url), 'Sign in')
    watchChallenge(id, conn, info.targetId, url, info.title ?? '')
  })
  conn.send('Target.setDiscoverTargets', { discover: true }).catch(() => undefined)
}

// --- A page only the person can get past ----------------------------------------
//
// The browser has to reopen without remote control, and a browser opening takes the keyboard. So
// when it is an agent's page, the person is asked in the chat first and their "Open Brave" opens it
// (showBrowserWindow). In a tab no agent holds they are already there: it opens at once.

type SignInOpts = NonNullable<Parameters<typeof signInYourself>[2]>
/** Shows the card; settles when it is answered or `signal` takes it away. */
type HandOverAsk = (
  paneId: string,
  browser: string,
  what: string,
  signal: AbortSignal
) => Promise<unknown>
let askHandOver: HandOverAsk | null = null
export function setHandOverAsk(fn: HandOverAsk | null): void {
  askHandOver = fn
}
const waitingForPerson = new Map<BrowserId, () => void>()

/** The conversation whose agent holds this tab. */
const paneOfTab = (targetId: string): string | undefined =>
  [...pages].find(([, p]) => p.targetId === targetId && !p.session.closed)?.[0]

function handOver(
  id: BrowserId,
  targetId: string,
  url: string,
  what: string,
  opts: SignInOpts = {},
  /** Where to ask, and in which words, when it is not simply the tab's own conversation. */
  ask: { pane?: string; preview?: string } = {}
): void {
  const pane = ask.pane ?? paneOfTab(targetId)
  const token = Symbol()
  opts = { ...opts, requestedByScope: pane ? scopeOfPane(pane) : undefined, requestToken: token }
  if (!pane || !askHandOver) return void signInYourself(id, url, opts).catch(() => undefined)
  if (waitingForPerson.has(id)) return
  const over = new AbortController()
  const open = (): void => {
    waitingForPerson.delete(id)
    void signInYourself(id, url, opts)
      .catch(() => undefined)
      .finally(() => over.abort())
  }
  waitingForPerson.set(id, open)
  const name = browserName(id)
  const closed = (answer: unknown): void => {
    // Skipped, or nobody answered: nothing opens.
    if (waitingForPerson.get(id) === open) waitingForPerson.delete(id)
    // Only their Done closes the window; a card that ran out leaves them to it.
    else if (answer === 'yes' && !over.signal.aborted) finishRequestedSignIn(id, scopeOfPane(pane), token)
  }
  void askHandOver(
    pane,
    name,
    ask.preview ??
      `${what} in ${name}: a site turned the agent away. "Open ${name}" opens it for you without the agent, and the agent carries on once you are through.`,
    over.signal
  ).then(closed, closed)
}

// --- Cloudflare's "verify you are human" ---------------------------------------
//
// A browser started with remote control tells every page it is automated
// (navigator.webdriver, for as long as it runs), and Cloudflare's check then
// fails a human's own click: seen by hand on Brave — the same profile passes
// when opened without remote control, and fails with it, with the debugger
// detached from the tab too. Nothing is faked here. A challenge that is still
// up after a moment is handed to the person: the browser reopens with remote
// control OFF on the same page, they click, and once Cloudflare's clearance
// cookie is in the profile the agent gets its browser back with it.

/** A challenge that clears by itself does so within this; later it needs a person. */
const CHALLENGE_GRACE_MS = process.env.COVE_E2E_QUIET === '1' ? 1000 : 8000
/** Don't hand the same site over again at once if the last time didn't clear it. */
const CHALLENGE_AGAIN_MS = 3 * 60_000
const challengeTimers = new Map<string, ReturnType<typeof setTimeout>>()
const challengeHandedOver = new Map<string, number>()

function watchChallenge(
  id: BrowserId,
  conn: BrowserConnection,
  targetId: string,
  url: string,
  title: string
): void {
  const key = `${id}:${targetId}`
  const pending = challengeTimers.get(key)
  if (pending) clearTimeout(pending)
  challengeTimers.delete(key)
  if (!isCloudflareChallenge(url, title)) return
  let host = ''
  let site = ''
  try {
    const u = new URL(url)
    host = u.hostname
    site = u.origin
  } catch {
    return
  }
  challengeTimers.set(
    key,
    setTimeout(() => {
      challengeTimers.delete(key)
      const tab = conn.tabs.get(targetId)
      // Gone, or moved on: it cleared by itself.
      if (conn.closed || !tab || !isCloudflareChallenge(tab.url, tab.title)) return
      if (Date.now() - (challengeHandedOver.get(`${id}:${host}`) ?? 0) < CHALLENGE_AGAIN_MS) return
      challengeHandedOver.set(`${id}:${host}`, Date.now())
      handOver(id, targetId, tab.url || site, `Pass the "are you human" check on ${host}`, {
        cookieHost: host.replace(/^www\./, ''),
        cookieNames: CLOUDFLARE_COOKIE
      })
    }, CHALLENGE_GRACE_MS)
  )
}

// --- The same check inside a site's own sign-in form -----------------------------
//
// 360dialog's sign-in (2026-12-30): Turnstile is a box in the form, loads fine with Brave Shields on,
// and fails in a browser under remote control, for the person's own click too. The page then only says
// "The security check couldn't be shown". Here the person is asked first in every case, also for a tab
// they opened themselves: they may be typing in it, so it is never closed under them.

/** Tabs whose sign-in is held up by such a check, with the address it was seen on. */
const stuckTabs = new Map<string, string>()

function watchEmbeddedCheck(id: BrowserId, conn: BrowserConnection, targetId: string): void {
  const key = `${id}:${targetId}:embedded`
  const pending = challengeTimers.get(key)
  if (pending) clearTimeout(pending)
  challengeTimers.set(
    key,
    setTimeout(() => {
      challengeTimers.delete(key)
      void lookAtEmbeddedCheck(id, conn, targetId).catch(() => undefined)
    }, CHALLENGE_GRACE_MS)
  )
}

async function lookAtEmbeddedCheck(
  id: BrowserId,
  conn: BrowserConnection,
  targetId: string
): Promise<void> {
  const url = conn.tabs.get(targetId)?.url ?? ''
  if (conn.closed || !/^https?:/.test(url)) return
  // A whole-page check has its own watcher (watchChallenge).
  if (isCloudflareChallenge(url, conn.tabs.get(targetId)?.title ?? '')) return
  const { sessionId } = await conn.send<{ sessionId: string }>('Target.attachToTarget', {
    targetId,
    flatten: true
  })
  let look: { password: boolean; passed: boolean } | undefined
  try {
    const res = await conn.send<{ result?: { value?: typeof look } }>(
      'Runtime.evaluate',
      { expression: LOOK_AT_CHECK, returnByValue: true },
      sessionId
    )
    look = res.result?.value
  } finally {
    void conn.send('Target.detachFromTarget', { sessionId }).catch(() => undefined)
  }
  if (!look || !checkNeedsPerson(url, look) || conn.tabs.get(targetId)?.url !== url) return
  stuckTabs.set(targetId, url)
  const { hostname: host, host: site } = new URL(url)
  const pane =
    paneOfTab(targetId) ??
    [...pages].reverse().find(([, p]) => p.browser === id && !p.session.closed)?.[0]
  // No conversation to ask in: "Sign in yourself" still opens this page.
  if (!pane || !askHandOver) return
  if (Date.now() - (challengeHandedOver.get(`${id}:${site}`) ?? 0) < CHALLENGE_AGAIN_MS) return
  challengeHandedOver.set(`${id}:${site}`, Date.now())
  const name = browserName(id)
  handOver(
    id,
    targetId,
    url,
    '',
    { cookieNames: [] },
    {
      pane,
      preview:
        `Sign in to ${host} yourself. Its security check does not pass while the agent is connected to ${name}. ` +
        `"Open ${name}" reopens the page without the agent. Press Done here once you are signed in.`
    }
  )
}

/** The page the person means: the one held up by a check, else this conversation's, else the front tab. */
async function pageForPerson(id: BrowserId, paneId?: string): Promise<string | undefined> {
  const conn = running.get(id)
  if (!conn || conn.closed) return undefined
  const mine = paneId ? existingExternalPage(paneId)?.targetId : undefined
  if (mine && stuckTabs.has(mine)) return stuckTabs.get(mine)
  for (const [targetId, url] of stuckTabs) if (conn.tabs.has(targetId)) return url
  const web = (url?: string): string | undefined => (url && /^https?:/.test(url) ? url : undefined)
  const own = web(mine ? conn.tabs.get(mine)?.url : undefined)
  if (own) return own
  const tabs = [...conn.tabs].map(([targetId, t]) => ({ targetId, url: t.url })).reverse()
  return web((await frontTab(conn, tabs))?.url)
}

/**
 * "Sign in yourself": the page on show, reopened without the agent, for any site. Google's own
 * sign-in when there is no page. The person says when they are through (finishSignIn).
 */
export async function openForPerson(id: BrowserId, paneId?: string, requestedByScope?: string, requestToken?: symbol, requestSignal?: AbortSignal): Promise<void> {
  const waiting = waitingForPerson.get(id)
  if (waiting) return waiting()
  // A start held up by a dialog stays paused (ensureRunning): only choosing the browser again retries it.
  const failure = startupFailures.get(id)
  if (failure) throw failure
  closedByUser.delete(id)
  const url = await pageForPerson(id, paneId)
  if (requestSignal?.aborted) return
  if (!url) return signInYourself(id, undefined, { requestedByScope, requestToken, openedByScope: paneId ? scopeOfPane(paneId) : undefined })
  if (isGoogleSignIn(url)) return signInYourself(id, signInRetryUrl(url), { requestedByScope, requestToken, openedByScope: paneId ? scopeOfPane(paneId) : undefined })
  return signInYourself(id, url, { cookieNames: [], requestedByScope, requestToken, openedByScope: paneId ? scopeOfPane(paneId) : undefined })
}

/**
 * While an agent's own ask is up (browser_ask_user, without_agent): its "Open Brave" opens the page
 * without the agent. Returns how to take that back.
 */
export type SignInOffer = (() => void) & { finish: () => void }
export function offerWithoutAgent(id: BrowserId, paneId: string): SignInOffer {
  const scope = scopeOfPane(paneId)
  const token = Symbol()
  const completed = new AbortController()
  if (waitingForPerson.has(id)) return Object.assign(() => undefined, { finish: () => undefined })
  const open = (): void => {
    waitingForPerson.delete(id)
    void openForPerson(id, paneId, scope, token, completed.signal).catch(() => undefined)
  }
  waitingForPerson.set(id, open)
  return Object.assign(() => {
    if (waitingForPerson.get(id) === open) waitingForPerson.delete(id)
  }, { finish: () => {
    completed.abort()
    finishRequestedSignIn(id, scope, token)
  } })
}

/**
 * On quit: close the browsers Superagent started. They run with remote control
 * switched on, which shouldn't outlive the app that asked for it — and "quit
 * means quit" already holds for every agent and routine it started. (Closing
 * the pipe alone would do it too; SIGTERM is the prompt, clean way.)
 */
export function closeExternalBrowsers(): void {
  for (const id of [...signingIn.keys()]) endSignIn(id)
  for (const [id, conn] of running) {
    // Browser.close saves its cookies first — a sign-in made just before quitting
    // survives. SIGTERM a moment later in case it doesn't answer.
    conn.send('Browser.close').catch(() => undefined)
    const t = setTimeout(() => {
      try {
        conn.proc.kill('SIGTERM')
      } catch {
        // already gone
      }
    }, 1500)
    conn.proc.once('exit', () => clearTimeout(t))
    running.delete(id)
  }
}

/**
 * Bring the agent's browser window forward — "Open window", the stuck card, and
 * the first sign-in. Asked of that browser itself (CDP Page.bringToFront):
 * `open -a Brave` raised whichever Brave macOS liked, usually the user's
 * everyday one rather than the agent's. `open -a` is only the last resort.
 */
export async function showBrowserWindow(id: BrowserId, paneId?: string): Promise<void> {
  // Showing a window never authorizes a retry by itself: the person's own actions
  // (browsers:show, choosing the browser) call allowBrowserReopen before this.
  if (startupFailures.has(id)) return
  const waiting = waitingForPerson.get(id)
  if (waiting) return waiting()
  try {
    const page = paneId ? existingExternalPage(paneId) : undefined
    if (page) {
      await page.sendCommand('Page.bringToFront')
      return
    }
    const conn = running.get(id)
    if (conn && !conn.closed) {
      const { targetInfos } = await conn.send<{
        targetInfos: { targetId: string; type: string }[]
      }>('Target.getTargets')
      const tab = targetInfos.find((t) => t.type === 'page')
      if (tab) {
        const { sessionId } = await conn.send<{ sessionId: string }>('Target.attachToTarget', {
          targetId: tab.targetId,
          flatten: true
        })
        await conn.send('Page.bringToFront', {}, sessionId)
        await conn.send('Target.detachFromTarget', { sessionId }).catch(() => {})
        return
      }
    }
  } catch {
    // fall through to the last resort
  }
  const a = APPS.find((x) => x.id === id)
  if (a) execFile('open', ['-a', a.bundle.replace(/\.app$/, '')], () => {})
}

// --- Talking to a tab ----------------------------------------------------------

type CdpEvent = (method: string, params: Record<string, unknown>) => void

/** One tab's session, over its browser's pipe. */
export class CdpSession {
  private detached = false

  constructor(
    private conn: BrowserConnection,
    readonly sessionId: string
  ) {
    conn.on((method, params) => {
      if (method === 'Target.detachedFromTarget' && params.sessionId === sessionId) {
        this.detached = true
      }
    })
  }

  get closed(): boolean {
    return this.detached || this.conn.closed
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('The browser tab closed.'))
    return this.conn.send<T>(method, params, this.sessionId)
  }

  on(listener: CdpEvent): () => void {
    return this.conn.on((method, params, sessionId) => {
      if (sessionId === this.sessionId) listener(method, params)
    })
  }

  /** Told once when the tab is gone: closed, let go, or its browser quit. */
  onClosed(fn: () => void): void {
    if (this.closed) return fn()
    const off = this.conn.on((method, params) => {
      if (method !== 'Target.detachedFromTarget' || params.sessionId !== this.sessionId) return
      off()
      fn()
    })
    this.conn.proc.once('exit', () => {
      off()
      fn()
    })
  }

  /** The session of a frame attached from this one (`Target.setAutoAttach`). */
  child(sessionId: string): CdpSession {
    let c = this.children.get(sessionId)
    if (!c) this.children.set(sessionId, (c = new CdpSession(this.conn, sessionId)))
    return c
  }
  private children = new Map<string, CdpSession>()
}

const LOGIN_HERE =
  'This tab has just come to an address with a name and password in it, so nothing of the page was given to you. What you did there was done: do not repeat it. Read the page again (browser_read_page): it is opened afresh without them first.'
const LOGIN_POSTED =
  'This page is the answer to a form whose address has a name and password in it, so you cannot see it. The form was sent: do not send it again. browser_navigate to another page to go on, or ask the user what this one says.'

/** One tab in the external browser, driven for one chat. */
export class ExternalPage {
  constructor(
    readonly browser: BrowserId,
    readonly session: CdpSession,
    readonly targetId: string,
    private conn: BrowserConnection
  ) {
    session.on((method, params) => {
      if (method === 'Page.frameNavigated') {
        const frame = params.frame as { id?: string; parentId?: string; url?: string; loaderId?: string }
        if (frame.parentId) return
        // Sooner than the browser's own word on the tab, and before anything the page says.
        this.loader = frame.loaderId ?? ''
        if (hasLogin(frame.url ?? '')) conn.cameWithLogin(targetId)
        if (this.hasLogin) this.unheard.add(this.loader)
      }
      if (method !== 'Network.requestWillBeSent') return
      if (this.hasLogin || hasLogin(String(params.documentURL ?? ''))) this.unheard.add(String(params.loaderId))
      if (params.type === 'Document' && params.frameId === targetId)
        this.posted = (params.request as { method?: string }).method === 'POST'
    })
    this.onLogin(() => this.unheard.add(this.loader))
  }
  private loader = ''
  /** Pages with a login in their address, by load: an answer to one of their requests can come after they are left. */
  private readonly unheard = new Set<string>()

  /** What this tab says now (console, network, dialogs) is a page's that agents get nothing of. */
  isUnheard(params: Record<string, unknown> = {}): boolean {
    return this.hasLogin || this.unheard.has(String(params.loaderId))
  }
  /** Called when this tab comes to an address with a login in it. */
  onLogin(f: () => void): void {
    const told = (id: string): void => {
      if (this.session.closed) this.conn.onLogin.delete(told)
      else if (id === this.targetId) f()
    }
    this.conn.onLogin.add(told)
  }
  /** The page is the answer to a form: loaded again, it would be another page, or the form would be sent twice. */
  private posted = false
  private shedding: Promise<void> | null = null

  /** Its address, or one it came from, has a login in it. */
  get hasLogin(): boolean {
    return this.conn.withLogin.has(this.targetId)
  }
  get isOurs(): boolean {
    return this.conn.ours.has(this.targetId)
  }

  /**
   * Nothing of a page whose address has a login in it goes to an agent: a script there can spell the password in
   * any way, so no answer can be cleaned of it. Asked after each step too: the page may have gone there meanwhile.
   */
  private refuse(): void {
    if (this.hasLogin) throw new Error(this.posted ? LOGIN_POSTED : LOGIN_HERE)
  }

  /**
   * Load an address as typed. A name and password in it are kept out of the page, which would read them back
   * (document.URL, navigation.entries(), the browser's own error page): they answer its site's question instead.
   */
  async loadURL(url: string): Promise<void> {
    if (this.hasLogin) await this.empty()
    const done = hasLogin(url) ? await this.answerOnce(url) : null
    try {
      await this.go(bareAddress(url))
    } finally {
      await done?.()
    }
  }

  /** Until the returned function is called: this login for the page's own site, once. Never a proxy, never a frame. */
  private async answerOnce(url: string): Promise<() => Promise<void>> {
    const { origin, username, password } = new URL(url)
    const plain = (s: string): string => {
      try {
        return decodeURIComponent(s)
      } catch {
        return s
      }
    }
    let login: { username: string; password: string } | null = {
      username: plain(username),
      password: plain(password)
    }
    const off = this.session.on((method, params) => {
      if (method !== 'Fetch.requestPaused' && method !== 'Fetch.authRequired') return
      const p = params as {
        requestId: string
        frameId?: string
        request: { url: string }
        authChallenge?: { source?: string }
      }
      const page = p.frameId === this.targetId
      const here = URL.canParse(p.request.url) && new URL(p.request.url).origin === origin
      // Sent on to another site: nothing after that is what it was typed for.
      if (page && !here) login = null
      const send = (method: string, more: object = {}): void =>
        void this.session.send(method, { requestId: p.requestId, ...more }).catch(() => undefined)
      if (method === 'Fetch.requestPaused') return send('Fetch.continueRequest')
      const answer = page && p.authChallenge?.source !== 'Proxy' ? login : null
      if (answer) login = null
      // Default: the browser asks the person itself.
      send('Fetch.continueWithAuth', {
        authChallengeResponse: answer
          ? { response: 'ProvideCredentials', ...answer }
          : { response: 'Default' }
      })
    })
    await this.session.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', resourceType: 'Document' }],
      handleAuthRequests: true
    })
    return async () => {
      login = null
      await this.session.send('Fetch.disable').catch(() => undefined)
      off()
    }
  }

  /** By way of an empty page: the next one is told of the addresses beside it when it opens. */
  private async empty(): Promise<void> {
    await this.go('about:blank')
    await this.session.send('Page.resetNavigationHistory')
    this.conn.withLogin.delete(this.targetId)
  }

  /**
   * Before an agent's step: a tab of ours that had an address with a login in it (a link, or typed there by
   * hand) starts afresh on the page it is on, without what came before. Never a tab the person opened (ownCopy),
   * and not the answer to a form: that one is refused (refuse), and left by going elsewhere.
   */
  shedLogin(): Promise<void> {
    if (this.shedding) return this.shedding
    if (!this.isOurs || !this.hasLogin || this.posted) return Promise.resolve()
    const at = this.conn.tabs.get(this.targetId)?.url ?? ''
    this.shedding = (async () => {
      try {
        await this.empty()
        if (/^https?:/.test(at)) await this.loadURL(at)
        await this.session.send('Page.resetNavigationHistory')
      } catch {
        // The page did not open again: the agent is told by its own step.
      } finally {
        this.shedding = null
      }
    })()
    return this.shedding
  }

  private async go(url: string): Promise<void> {
    // This load's own end, or that of a page it moves on to by script before it is done. The page before it can
    // still say it has loaded, and an agent would read that one.
    const arrived: string[] = []
    const ended: string[] = []
    let mine: string | undefined
    let resolve = (): void => {}
    const loaded = new Promise<void>((r) => (resolve = r))
    const off = this.session.on((method, params) => {
      const frame = params.frame as { parentId?: string; loaderId?: string } | undefined
      if (method === 'Page.frameNavigated' && frame && !frame.parentId) arrived.push(frame.loaderId ?? '')
      else if (method === 'Page.loadEventFired') ended.push(arrived.at(-1) ?? '')
      if (over()) resolve()
    })
    const over = (): boolean => {
      const from = mine ? arrived.indexOf(mine) : -1
      return from >= 0 && ended.some((id) => arrived.lastIndexOf(id) >= from)
    }
    const timer = setTimeout(resolve, 20000)
    try {
      const res = await this.session.send<{ errorText?: string; loaderId?: string }>('Page.navigate', {
        url
      })
      if (res.errorText) throw new Error(`Couldn't open ${bareAddress(url)}: ${res.errorText}`)
      // None: a move inside the page that is there.
      if (!res.loaderId) return
      mine = res.loaderId
      if (!over()) await loaded
    } finally {
      clearTimeout(timer)
      off()
    }
  }

  /** Its address with a typed name and password still in it: only to take those out of what a script read. */
  get fullURL(): string {
    return this.conn.tabs.get(this.targetId)?.url ?? ''
  }

  async getURL(): Promise<string> {
    return String((await this.executeJavaScript('location.href')) ?? '')
  }

  async executeJavaScript(expression: string): Promise<unknown> {
    this.refuse()
    const res = await this.session.send<{
      result?: { value?: unknown }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    this.refuse()
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'Script error'
      )
    }
    return res.result?.value
  }

  async sendCommand<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.refuse()
    const out = await this.session.send<T>(method, params)
    // A click or key says nothing, and was made: what is asked next is refused.
    if (!method.startsWith('Input.')) this.refuse()
    return out
  }

  /**
   * Close every tab or popup this tab opened, and what those opened, all the way
   * down. A same-origin window holding `opener` can read this page; a sign-in
   * (logins.ts) closes them first, so a script planted in one is gone.
   */
  async closeOpened(): Promise<number> {
    const { targetInfos } = await this.conn.send<{
      targetInfos: { targetId: string; openerId?: string }[]
    }>('Target.getTargets')
    const chain = new Set([this.targetId])
    let grew = true
    while (grew) {
      grew = false
      for (const t of targetInfos)
        if (t.openerId && chain.has(t.openerId) && !chain.has(t.targetId)) {
          chain.add(t.targetId)
          grew = true
        }
    }
    chain.delete(this.targetId)
    for (const targetId of chain)
      await this.conn.send('Target.closeTarget', { targetId }).catch(() => {})
    return chain.size
  }

  /**
   * Developer tools are open somewhere in this browser: their Network and Console
   * panels would keep what a sign-in types. Asked over every target type
   * (`filter: [{}]`); a browser that will not say counts as open.
   */
  async devtoolsOpen(): Promise<boolean> {
    try {
      const { targetInfos } = await this.conn.send<{
        targetInfos: { type: string; url: string }[]
      }>('Target.getTargets', {
        filter: [{}]
      })
      return devtoolsIn(targetInfos)
    } catch {
      return true
    }
  }

  /** Close this tab in the browser. */
  async close(): Promise<void> {
    await this.conn.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {})
  }
}

const pages = new Map<string, ExternalPage>()
const pageListeners = new Set<(paneId: string, page: ExternalPage) => void>()

/** Hear about each tab as it's opened for a pane — the live view starts from this. */
export function onExternalPage(fn: (paneId: string, page: ExternalPage) => void): () => void {
  pageListeners.add(fn)
  return () => pageListeners.delete(fn)
}

export function existingExternalPage(paneId: string): ExternalPage | undefined {
  const p = pages.get(paneId)
  return p && !p.session.closed ? p : undefined
}

/** Take a tab for a pane: attach to it and make it the one the pane's tools act on. */
async function attach(
  paneId: string,
  id: BrowserId,
  conn: BrowserConnection,
  targetId: string
): Promise<ExternalPage> {
  const { sessionId } = await conn.send<{ sessionId: string }>('Target.attachToTarget', {
    targetId,
    flatten: true
  })
  const session = new CdpSession(conn, sessionId)
  await Promise.all([
    session.send('Page.enable'),
    session.send('Runtime.enable'),
    session.send('Network.enable'),
    // The tab sits behind others (openBehind): without this the page is told it is hidden and stops
    // drawing. Only what the page is told; it takes no focus on the Mac.
    session.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined)
    // Nothing is injected into pages. Pipe control marks the browser as
    // automated (navigator.webdriver is true) and a human check is handed to
    // the person in a browser without remote control (watchTabs), not hidden.
  ])
  const page = new ExternalPage(id, session, targetId, conn)
  // What the tab went through before we followed it.
  const past = await session
    .send<{ entries?: { url: string }[] }>('Page.getNavigationHistory')
    .catch(() => null)
  for (const e of past?.entries ?? []) if (hasLogin(e.url)) conn.cameWithLogin(targetId)
  pages.set(paneId, page)
  for (const l of pageListeners) l(paneId, page)
  return page
}

/** The pane's tab in its external browser, opened on first use. */
export async function externalPage(paneId: string, id: BrowserId): Promise<ExternalPage> {
  const have = existingExternalPage(paneId)
  if (have && have.browser === id) {
    if (have.hasLogin && !have.isOurs) return ownCopy(paneId, have)
    await have.shedLogin()
    return have
  }
  const conn = await ensureRunning(id)
  // The browser opens with one blank tab: use that before opening another.
  const ours = new Set([...pages.values()].map((p) => p.targetId))
  const { targetInfos } = await conn.send<{
    targetInfos: { targetId: string; type: string; url: string; attached: boolean }[]
  }>('Target.getTargets')
  const blank = targetInfos.find(
    (t) => t.type === 'page' && t.url === 'about:blank' && !t.attached && !ours.has(t.targetId)
  )
  const targetId = blank?.targetId ?? (await openBehind(conn))
  // The blank tab it started with is ours from here on: there is nothing in it to go back to.
  conn.ours.add(targetId)
  return attach(paneId, id, conn, targetId)
}

/**
 * A tab the person opened whose address, or an earlier one, has a login in it. Cleared, it would lose their Back,
 * and what a script there answers cannot be cleaned: so the pane's tools get the same page, without the login,
 * in a tab of ours, and theirs stays as it is.
 */
const copying = new Map<string, Promise<ExternalPage>>()
/** The copies made, by the person's tab they are of, and the address it had: chosen again, the agent goes back to it. */
const copies = new WeakMap<BrowserConnection, Map<string, { targetId: string; at: string }>>()
function ownCopy(paneId: string, theirs: ExternalPage): Promise<ExternalPage> {
  const key = `${paneId} ${theirs.targetId}`
  const now = copying.get(key)
  if (now) return now
  const at = theirs.fullURL
  const making = (async () => {
    const conn = await ensureRunning(theirs.browser)
    const made = copies.get(conn) ?? new Map<string, { targetId: string; at: string }>()
    copies.set(conn, made)
    const old = made.get(key)
    if (old?.at === at && conn.tabs.has(old.targetId) && ![...pages.values()].some((p) => p.targetId === old.targetId && !p.session.closed))
      return switchExternalTab(paneId, theirs.browser, old.targetId)
    const page = await openExternalTab(paneId, theirs.browser)
    // One that does not open shows the browser's own page saying so, as theirs does.
    made.set(key, { targetId: page.targetId, at })
    if (/^https?:/.test(at)) await page.loadURL(at).catch(() => undefined)
    return page
  })().finally(() => copying.delete(key))
  copying.set(key, making)
  return making
}

/** A tab in the external browser, as the agent's tab tools list it. */
export interface ExternalTab {
  targetId: string
  title: string
  url: string
  /** The tab this pane's tools act on. */
  mine: boolean
  /** Another chat's agent is working in it. */
  taken: boolean
}

/**
 * Every tab open in the project's external browser, oldest first — the ones the
 * user opened themselves included, so "look at the tab I just opened" works.
 */
export async function externalTabs(paneId: string, id: BrowserId): Promise<ExternalTab[]> {
  const conn = await ensureRunning(id)
  const mine = existingExternalPage(paneId)?.targetId
  const others = new Set(
    [...pages]
      .filter(([p, page]) => p !== paneId && !page.session.closed)
      .map(([, p]) => p.targetId)
  )
  // Titles and addresses asked for now (the events that fill conn.tabs lag a
  // page's title); the order is conn.tabs', which is the order they were opened.
  const { targetInfos } = await conn.send<{
    targetInfos: { targetId: string; type: string; url: string; title: string }[]
  }>('Target.getTargets')
  const live = new Map(
    targetInfos
      .filter((t) => t.type === 'page' && !/^(devtools|chrome-extension):/.test(t.url))
      .map((t) => [t.targetId, t])
  )
  const order = [...conn.tabs.keys()].filter((id) => live.has(id))
  for (const id of live.keys()) if (!order.includes(id)) order.push(id)
  return order.map((targetId) => ({
    targetId,
    // Chromium reports the name and password an address was typed with, and any chat may ask for this list.
    // A page with a login in its address can put it in its title in any spelling, so that title is not given.
    title: hasLogin(live.get(targetId)!.url) || conn.withLogin.has(targetId) ? '' : bareText(live.get(targetId)!.title),
    url: bareAddress(live.get(targetId)!.url),
    mine: targetId === mine,
    taken: others.has(targetId)
  }))
}

/**
 * A pane shown with no tab of its own yet: give it the browser's newest tab
 * that no other chat is using (or a new one), so the pane streams at once.
 * Only when the browser is already running — showing a project never launches
 * it on its own; picking it, or the agent's first step, does.
 */
export async function adoptTab(paneId: string): Promise<ExternalPage | null> {
  const id = externalBrowserForPane(paneId)
  if (!id) return null
  const conn = running.get(id)
  if (!conn || conn.closed || signingIn.has(id)) return null
  if (existingExternalPage(paneId)) return null
  const taken = new Set([...pages.values()].filter((p) => !p.session.closed).map((p) => p.targetId))
  const { targetInfos } = await conn.send<{
    targetInfos: { targetId: string; type: string; url: string }[]
  }>('Target.getTargets')
  const open = targetInfos.filter(
    (t) =>
      t.type === 'page' && !/^(devtools|chrome-extension):/.test(t.url) && !taken.has(t.targetId)
  )
  // The tab at the front of the browser's window: what you would see if you
  // looked at it, which is what "show me the browser" means. Failing that the
  // newest, by the order this browser opened them (see watchTabs).
  const order = [...conn.tabs.keys()]
  const newestFirst = [...open].sort(
    (a, b) => order.indexOf(b.targetId) - order.indexOf(a.targetId)
  )
  const pick = (await frontTab(conn, newestFirst)) ?? newestFirst[0] ?? null
  if (existingExternalPage(paneId)) return null
  return pick ? attach(paneId, id, conn, pick.targetId) : externalPage(paneId, id)
}

/**
 * Which of these tabs is the one showing in its window. The browser does not
 * say; each page does (a tab behind another reports itself hidden), so they
 * are asked in turn, newest first. Only a handful: past that the newest will do.
 */
async function frontTab<T extends { targetId: string }>(
  conn: BrowserConnection,
  tabs: T[]
): Promise<T | null> {
  for (const tab of tabs.slice(0, 8)) {
    const shown = await Promise.race([
      (async () => {
        const { sessionId } = await conn.send<{ sessionId: string }>('Target.attachToTarget', {
          targetId: tab.targetId,
          flatten: true
        })
        try {
          const res = await conn.send<{ result?: { value?: unknown } }>(
            'Runtime.evaluate',
            { expression: 'document.visibilityState', returnByValue: true },
            sessionId
          )
          return res.result?.value === 'visible'
        } finally {
          void conn.send('Target.detachFromTarget', { sessionId }).catch(() => {})
        }
      })().catch(() => false),
      new Promise<boolean>((r) => setTimeout(() => r(false), 1500))
    ])
    if (shown) return tab
  }
  return null
}

/** Move a pane's tools to another tab. The tab they leave stays open. */
export async function switchExternalTab(
  paneId: string,
  id: BrowserId,
  targetId: string
): Promise<ExternalPage> {
  const conn = await ensureRunning(id)
  const was = existingExternalPage(paneId)
  if (was?.targetId === targetId) return was
  const page = await attach(paneId, id, conn, targetId)
  if (was)
    void conn.send('Target.detachFromTarget', { sessionId: was.session.sessionId }).catch(() => {})
  return page.hasLogin && !page.isOurs ? ownCopy(paneId, page) : page
}

/** Open a new tab and move the pane's tools to it. */
export async function openExternalTab(
  paneId: string,
  id: BrowserId,
  url?: string
): Promise<ExternalPage> {
  const conn = await ensureRunning(id)
  const targetId = await openBehind(conn)
  const page = await switchExternalTab(paneId, id, targetId)
  if (url) await page.loadURL(url)
  return page
}

/** Close a tab. The pane whose tab it was opens a new one on its next step. */
export async function closeExternalTab(id: BrowserId, targetId: string): Promise<void> {
  const conn = await ensureRunning(id)
  conn.ownClose = true
  await conn.send('Target.closeTarget', { targetId }).catch(() => {})
  conn.tabs.delete(targetId)
  for (const [paneId, page] of pages) if (page.targetId === targetId) pages.delete(paneId)
}

/** Pick a different browser for a project: its tabs there are closed. */
export function forgetExternalPages(scope: string): void {
  for (const [paneId, page] of pages) {
    if (inScope(paneId, scope)) {
      void page.close()
      pages.delete(paneId)
    }
  }
}

// --- The live view ------------------------------------------------------------

/**
 * The pane shows the external tab live: Chrome's screencast sends a JPEG each
 * time the page changes (nothing while it's still), and each frame must be
 * acknowledged before the next comes. Only while a pane is actually showing it.
 *
 * A browser draws only the tab at the front of its window. The pane's tab is
 * often not that one — the agent opened another, or you clicked a different
 * tab — and then the screencast started, the address arrived, and no picture
 * ever did. Focus emulation (what DevTools' "Emulate a focused page" and
 * every automation tool use) has the tab treated as shown for as long as the
 * pane watches it, without bringing Brave's window forward.
 */
const watchers = new Map<string, { to: WebContents; stop: () => void }>()

async function startScreencast(paneId: string, page: ExternalPage, to: WebContents): Promise<void> {
  watchers.get(paneId)?.stop()
  let gotFrame = false
  let stopped = false
  const off = page.session.on((method, params) => {
    if (to.isDestroyed()) return
    if (method === 'Page.screencastFrame') {
      gotFrame = true
      to.send('browsers:frame', { paneId, data: params.data })
      page.session.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
    } else if (method === 'Page.frameNavigated') {
      const frame = params.frame as { parentId?: string; url?: string }
      if (!frame.parentId && frame.url)
        to.send('browsers:url', { paneId, url: bareAddress(frame.url) })
    }
  })
  const stop = (): void => {
    stopped = true
    off()
    page.session.send('Page.stopScreencast').catch(() => {})
  }
  watchers.set(paneId, { to, stop })
  await page.session.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  await page.session
    .send('Page.startScreencast', { format: 'jpeg', quality: 72, maxWidth: 1600, maxHeight: 1600 })
    .catch(() => {})
  // Still nothing a moment later (a minimised window, a browser that ignores
  // the above): one still picture is better than an empty pane with an
  // address over it. Given up on rather than waited for, since a tab that is
  // not being drawn may never answer.
  setTimeout(() => {
    if (gotFrame || stopped || page.session.closed) return
    void Promise.race([
      page.session.send<{ data?: string }>('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 72
      }),
      new Promise<null>((r) => setTimeout(() => r(null), 4000))
    ])
      .then((shot) => {
        if (shot?.data && !gotFrame && !stopped && !to.isDestroyed())
          to.send('browsers:frame', { paneId, data: shot.data })
      })
      .catch(() => {})
  }, 1200)
  const url = await page.getURL().catch(() => '')
  if (url && !to.isDestroyed()) to.send('browsers:url', { paneId, url: bareAddress(url) })
}

export function registerExternalBrowserIpc(appIcon?: string): void {
  ownIcon = appIcon
  const reset = resetBrowserPicksOnce()
  if (reset)
    console.log(`[browser] ${reset} conversations back on the built-in browser (new default)`)
  ipcMain.handle('browsers:list', () =>
    installedBrowsers().map((b) => ({ ...b, icon: browserIcon(b.id) }))
  )
  // Not awaited: it resolves only when the user closes the sign-in window.
  // The user's own browser, for the built-in pane's "Continue in Brave".
  ipcMain.handle('browsers:yours', () => {
    const id = yourBrowser()
    return id ? { id, name: browserName(id) } : null
  })
  /**
   * Google refused the built-in pane: move this conversation to the user's own
   * browser and open the sign-in there, without the agent, going on to the
   * page they were headed for. One click instead of "switch the pill, then
   * Sign in yourself…".
   */
  ipcMain.handle('browsers:continue-in-yours', async (_e, paneId: string, url: string) => {
    if (namesIncognito(String(paneId))) return { ok: false, error: INCOGNITO_BROWSER }
    const id = yourBrowser()
    if (!id) return { ok: false, error: 'Brave, Chrome or Edge is needed to sign in to Google.' }
    const r = await switchBrowser(scopeOfPane(String(paneId)), id, { userInitiated: true })
    if (!r.ok) return r
    setHandsOff(String(paneId), false)
    void signInYourself(id, signInRetryUrl(String(url)), { openedByScope: scopeOfPane(String(paneId)) }).catch(() => undefined)
    return { ok: true, name: browserName(id) }
  })
  ipcMain.handle('browsers:sign-in', async (_e, id: BrowserId, paneId?: string) => {
    try {
      await openForPerson(id, paneId ? String(paneId) : undefined)
      return { ok: true }
    } catch (err) {
      const error = (err as Error).message
      dialog.showErrorBox('Could not open sign-in', error)
      return { ok: false, error }
    }
  })
  // The pane's "I'm signed in".
  ipcMain.handle('browsers:sign-in-done', (_e, id: BrowserId, windowId: string, paneId: string) => {
    const window = signInWindows.get(id)
    if (!window || typeof windowId !== 'string' || window.id !== windowId) return false
    // Compare the calling pane's chat with ownership recorded at launch,
    // rather than accepting a claimed owner from the sign-in event.
    if (window.doneScope && (typeof paneId !== 'string' || scopeOfPane(paneId) !== window.doneScope)) return false
    return finishSignIn(id)
  })
  ipcMain.handle('browsers:get', (_e, scope: string) => browserFor(String(scope)))
  // Picked on the pill: open it now — the first time, this is where the user signs in.
  ipcMain.handle('browsers:set', (_e, scope: string, id: BrowserId) =>
    switchBrowser(String(scope), id, { open: true, userInitiated: true })
  )
  ipcMain.handle('browsers:show', async (_e, paneId: string) => {
    const id = externalBrowserForPane(String(paneId))
    if (!id) return
    allowBrowserReopen(id)
    await showBrowserWindow(id, String(paneId))
  })
  ipcMain.on('browsers:watch', (e, paneId: string) => {
    const page = existingExternalPage(String(paneId))
    if (page) void startScreencast(String(paneId), page, e.sender)
    else {
      watchers.set(String(paneId), { to: e.sender, stop: () => {} })
      // Show the browser straight away rather than a blank "waiting" pane:
      // take its newest tab (onExternalPage below starts the stream).
      void adoptTab(String(paneId)).catch(() => undefined)
    }
  })
  ipcMain.on('browsers:unwatch', (_e, paneId: string) => {
    watchers.get(String(paneId))?.stop()
    watchers.delete(String(paneId))
  })
  // A tab opened after the pane started watching (the agent's first navigate).
  onExternalPage((paneId, page) => {
    const w = watchers.get(paneId)
    if (w && !w.to.isDestroyed()) void startScreencast(paneId, page, w.to)
  })
}
