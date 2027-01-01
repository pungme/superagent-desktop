import { allowQuit, flushAllTranscripts } from './transcripts'
import { drainBeforeQuit } from './quit-drain'
import { autoUpdater } from 'electron-updater'
import { GitHubProvider } from 'electron-updater/out/providers/GitHubProvider'
import { filterNonVersionEntries } from './update-feed'
import {
  RecoveringUpdateExecutor,
  isUpdateSessionError,
  UPDATE_REOPEN_MESSAGE
} from './update-executor'
import {
  BrowserWindow,
  Notification,
  app,
  ipcMain,
  autoUpdater as nativeUpdater
} from 'electron'
import { is } from '@electron-toolkit/utils'
import { appendFileSync } from 'fs'
import { join } from 'path'
import { kvGet, kvSet } from './store'
import { recordInterrupted } from './restart-resume'
import { saveLoopsForUpdate } from './loops'

/**
 * Opt-in beta updates. Off by default: a stable install only ever sees GitHub
 * releases that are NOT marked pre-release, so it stays on the "Latest" line no
 * matter what betas are published. On, `allowPrerelease` lets electron-updater
 * also consider pre-releases, and the newest of {latest stable, latest beta}
 * wins — so a beta tester is never stranded behind a stable that has moved on.
 *
 * The whole mechanism is this one flag plus how a release is published (a beta
 * is a GitHub pre-release, not make_latest). No channel files, nothing for a
 * stable user to opt out of — the default path is exactly what it was.
 */
const BETA_KEY = 'cove.betaUpdates'
export function betaUpdatesEnabled(): boolean {
  return kvGet(BETA_KEY) === '1'
}

/**
 * Background auto-update against the GitHub Releases feed (configured via the
 * `publish` block in electron-builder.yml → app-update.yml). Downloads a newer
 * release quietly and installs it on the next quit; the renderer is told when an
 * update is ready so it can offer a "Restart to update" affordance.
 *
 * Only runs in a packaged build. On macOS the running app must be signed with a
 * Developer ID for the update to actually apply (an unsigned/dev-cert build will
 * download but fail to swap itself in) — see the notarization notes.
 */
// Whether the updater has a package ready. Used by the explicit install path to
// decide whether it can hand off to ShipIt; merely closing a macOS window must
// never use it as a reason to quit and kill active agents.
let updateDownloaded = false
let readyVersion: string | null = null
let installer: (() => void) | null = null
/** A test run's waiting update: shown like a real one, and installing it only writes a note. */
const fakeUpdate = (): string | null =>
  (process.env.COVE_USER_DATA && process.env.COVE_E2E_FAKE_UPDATE) || null
// Where the updater stands, for the phone (`mac.update`). The window has its own `update:*` events.
export interface UpdateStatus {
  state: 'idle' | 'checking' | 'downloading' | 'upToDate' | 'failed'
  /** The version being downloaded. */
  next?: string
  /** Of the download, 0–100. */
  percent?: number
  /** Why it failed, in plain words. */
  problem?: string
}
let status: UpdateStatus = { state: 'idle' }
/** The check in flight: everyone who asks meanwhile gets the same one. */
let checking: ReturnType<typeof autoUpdater.checkForUpdates> | null = null
/** Set by startAutoUpdate, in a packaged build only. */
let checker: (() => ReturnType<typeof autoUpdater.checkForUpdates>) | null = null

export function updateStatus(): UpdateStatus {
  return status
}

/** A server that says nothing ends nothing by itself, so both waits have a limit. */
const CHECK_LIMIT_MS = 60_000
const STALL_LIMIT_MS = 5 * 60_000
/** macOS unpacking and verifying the file it was handed reports no progress. */
const STAGING_LIMIT_MS = 10 * 60_000
let executor: RecoveringUpdateExecutor | null = null
let stall: ReturnType<typeof setTimeout> | undefined
let download: { cancel: () => void } | null = null
/** The version macOS is preparing: downloaded, not yet installable. */
let staging: string | null = null
/** The version we stopped waiting for while macOS prepared it: its late answer still counts. */
let late: string | null = null
/** We ended this attempt ourselves: what it says on its way down does not overwrite why. */
let gaveUp = false

/** Also an "offline" error by `isOfflineError`, so it paints no banner for a background check. */
const silence = (): Error => new Error('network timeout: no answer from the update server')

/** electron-updater hands out the unfinished check or download again and again until it ends. */
function forget(field: 'checkForUpdatesPromise' | 'downloadPromise'): void {
  ;(autoUpdater as unknown as Record<string, unknown>)[field] = null
}

function watchDownload(limit: number, stalled: () => void): void {
  clearTimeout(stall)
  stall = setTimeout(stalled, limit)
}

function downloadOver(): void {
  clearTimeout(stall)
  staging = null
}

/** One check at a time, and none while a download runs: that one is already the newest found. */
function checkOnce(): ReturnType<typeof autoUpdater.checkForUpdates> {
  if (checking) return checking
  if (status.state === 'downloading')
    return Promise.resolve({ updateInfo: { version: status.next } } as never)
  status = { state: 'checking' }
  gaveUp = false
  let limit: ReturnType<typeof setTimeout> | undefined
  const unanswered = new Promise<never>((_, reject) => {
    limit = setTimeout(() => {
      const err = silence()
      failed(err)
      gaveUp = true
      executor?.abortAll(err)
      forget('checkForUpdatesPromise')
      reject(err)
    }, CHECK_LIMIT_MS)
  })
  checking = Promise.race([autoUpdater.checkForUpdates(), unanswered])
    .then((r) => {
      // No answer and no event: this build has no updater.
      if (!r && status.state === 'checking') status = { state: 'idle' }
      // A download that ends without saying so must not hold back every later check.
      const settled = (): void => {
        if (status.state === 'downloading' && !staging) {
          clearTimeout(stall)
          status = { state: 'idle' }
        }
      }
      download = r?.cancellationToken ?? download
      r?.downloadPromise?.then(settled, () => undefined)
      return r
    })
    .catch((err) => {
      failed(err)
      throw err
    })
    .finally(() => {
      clearTimeout(limit)
      checking = null
      // A download it started keeps its requests: it may still have to end them.
      if (status.state !== 'downloading') executor?.release()
    })
  return checking
}

/** "Check for updates" from a paired phone. Answers at once; `updateStatus` says how it goes. */
export function checkForUpdateNow(): void {
  if (fakeUpdate()) return
  if (!checker) {
    status = { state: 'failed', problem: "This is a development build. It doesn't update itself." }
    return
  }
  checker().catch(() => undefined)
}

function failed(err: unknown): void {
  // macOS can report one failure twice; the first says what happened.
  if (gaveUp || status.state === 'failed') return
  const preparing = staging !== null
  downloadOver()
  const msg = String((err as Error)?.message ?? err)
  if (noBuildForThisOs(msg)) {
    status = { state: 'upToDate' }
    return
  }
  // A download that was found and broke, or a check that never got that far.
  const downloading = status.state === 'downloading' || status.next !== undefined
  status = {
    state: 'failed',
    next: status.next,
    problem: isUpdateSessionError(err)
      ? UPDATE_REOPEN_MESSAGE
      : preparing
        ? 'macOS could not prepare the update. Try again, or look at Settings → About on the Mac.'
        : isOfflineError(msg)
        ? "Couldn't reach the update server. Check the Mac's internet connection."
        : `${downloading ? 'The download' : 'The check'} did not work. Try again, or look at Settings → About on the Mac.`
  }
}

/** The version that is downloaded and waits for a restart, or null. */
export function updateReadyVersion(): string | null {
  return fakeUpdate() ?? (updateDownloaded ? readyVersion : null)
}
/** Quit and relaunch into the downloaded update, now (nothing before startAutoUpdate). */
export function installUpdateNow(): void {
  if (fakeUpdate()) {
    appendFileSync(join(process.env.COVE_USER_DATA!, 'fake-install.txt'), `${fakeUpdate()}\n`)
    return
  }
  installer?.()
}
export function isUpdateDownloaded(): boolean {
  return updateDownloaded
}

// "Couldn't reach the server" is not "the update failed". A background check runs
// every couple of hours; being offline, on a VPN, or behind a flaky DNS at that
// moment (net::ERR_NAME_NOT_RESOLVED, ENOTFOUND, timeouts) is routine and retries
// on its own — surfacing it as a red "Update failed" banner is just noise. These
// markers cover Chromium net errors and Node dns/socket errors alike.
const OFFLINE_MARKERS = [
  'ERR_NAME_NOT_RESOLVED',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NETWORK_CHANGED',
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_CONNECTION_',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_TIMED_OUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETUNREACH',
  'ENETDOWN',
  'getaddrinfo',
  'network timeout',
  // Transient "couldn't reach GitHub cleanly" errors — GitHub's CDN throws HTTP/2
  // and QUIC protocol hiccups intermittently, and the feed fetch can come back
  // empty or reset mid-flight. These are retry-next-time blips, not "the update
  // failed"; without them electron-updater wraps the net error in its scary
  // "Cannot parse releases feed — please ensure a production release exists",
  // which alarms the user even though the release is perfectly fine.
  'ERR_HTTP2_PROTOCOL_ERROR',
  'ERR_QUIC_PROTOCOL_ERROR',
  'ERR_HTTP_RESPONSE_CODE_FAILURE',
  'ERR_EMPTY_RESPONSE',
  'ERR_RESPONSE_HEADERS_TRUNCATED',
  'ERR_CONTENT_LENGTH_MISMATCH',
  'ERR_SOCKET_NOT_CONNECTED'
  // Still deliberately NOT a bare 'net::' catch-all: genuinely actionable errors
  // (ERR_CERT_*, ERR_SSL_*, ERR_BLOCKED_BY_CLIENT) must still surface on a manual
  // "Check for updates".
]
function isOfflineError(message: string): boolean {
  return OFFLINE_MARKERS.some((m) => message.includes(m))
}

// GitHub provider that ignores releases whose tag is not a version (e.g. the
// "windows-beta" installer host) so they can never become "the newest release".
class VersionTagsOnlyProvider extends GitHubProvider {
  // httpRequest is protected in the base class; same signature.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected httpRequest(url: any, headers: any, token: any): Promise<string | null> {
    return super
      .httpRequest(url, headers, token)
      .then((body) =>
        body && String(url).endsWith('.atom') ? filterNonVersionEntries(body) : body
      )
  }
}

export function startAutoUpdate(): void {
  const checkForUpdates = checkOnce

  // Manual "check now" from Settings. Registered before the dev bail-out so the
  // invoke never dangles in dev — it just reports the current version. If a
  // newer release exists, autoDownload takes over and the usual restart banner
  // appears when it's ready.
  ipcMain.handle('update:check', async () => {
    if (is.dev) return { current: app.getVersion(), latest: null }
    try {
      const r = await checkForUpdates()
      return { current: app.getVersion(), latest: r?.updateInfo?.version ?? null }
    } catch (err) {
      const msg = String((err as Error)?.message ?? err)
      return {
        current: app.getVersion(),
        latest: null,
        error: isUpdateSessionError(err)
          ? UPDATE_REOPEN_MESSAGE
          : isOfflineError(msg)
            ? "Couldn't reach the update server — check your connection."
            : msg
      }
    }
  })

  // Read/flip the beta preference. get/set work in dev too (the toggle should
  // reflect and store the choice); the actual re-check is guarded below.
  ipcMain.handle('update:get-beta', () => betaUpdatesEnabled())
  ipcMain.handle('update:set-beta', (_e, on: boolean) => {
    kvSet(BETA_KEY, on ? '1' : '0')
    autoUpdater.allowPrerelease = on
    // Check straight away so turning it on pulls the newest beta now. Guarded
    // for dev, where checkForUpdates has no feed to read.
    if (!is.dev) checkForUpdates().catch(() => undefined)
    return on
  })

  const logLine = (level: string, ...args: unknown[]): void => {
    try {
      appendFileSync(
        logFile,
        `${new Date().toISOString()} [${level}] ${args
          .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
          .join(' ')}\n`
      )
    } catch {
      /* logging must never break the updater */
    }
  }

  const broadcast = (channel: string, payload: unknown): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload)
    }
  }

  // Registered before the dev bail-out, like update:check: Restart to update
  // must exist in every build so the path that ends the process can be tested
  // — the one that could not (beta.64–71) cost the user a day.
  // Renderer can trigger the install immediately (quit + relaunch into the update).
  // Quit and relaunch into the downloaded update, now. Also what closing the
  // last window does with the dot on and an update waiting (index.ts).
  // Two phones (or a phone and the window) may both confirm: one restart.
  let installing = false
  const install = (): void => {
    if (installing) return
    installing = true
    logLine('info', `install requested (downloaded=${updateDownloaded})`)
    // Chats that are mid-turn are written down now; the new version tells each to carry on.
    try {
      const loopsKept = saveLoopsForUpdate()
      if (loopsKept) logLine('info', `restart: ${loopsKept} loop(s) will be restored`)
      const woken = recordInterrupted()
      if (woken.length) logLine('info', `restart: ${woken.length} working chat(s) will be resumed`)
    } catch (err) {
      logLine('warn', `restart: could not note working chats: ${String(err)}`)
    }
    setImmediate(async () => {
      // The windows are about to be destroyed, which no save survives: let
      // every conversation land first (a few seconds at most), then tell the
      // quit guard to stand aside — it has nothing left to wait for.
      try {
        const stragglers = await flushAllTranscripts(8000)
        if (stragglers.length)
          logLine('warn', `restart: did not finish saving: ${stragglers.join(' | ')}`)
      } catch (err) {
        logLine('warn', `restart: flush failed: ${String(err)}`)
      }
      allowQuit()
      // app.exit() below skips quit handlers. Drain native terminal callbacks while
      // Node is alive, before destroying windows or starting the 1.2s fallback.
      await drainBeforeQuit()
      try {
        // Squirrel's ShipIt installs only once THIS process is gone, and it
        // gives up if the app is still running when it goes to swap the bundle
        // (SQRLInstallerErrorDomain -9, "App Still Running Error" — exactly what
        // the user's log showed). quitAndInstall goes through NSApp terminate,
        // which anything can veto: a window refusing to close, or a page in a
        // browser pane with a beforeunload handler. When that happens nothing
        // visible occurs at all, and ShipIt sits waiting for a process that
        // never dies — the "Restart to update does nothing" report.
        //
        // So: destroy the windows (destroy() cannot be vetoed), ask Squirrel to
        // install, and if we are somehow still alive a moment later, exit hard.
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.destroy()
        }
        // MacUpdater ignores quitAndInstall's arguments; it reads this property
        // when deciding whether to call nativeUpdater.quitAndInstall() or merely
        // app.quit(). Keep the assignment next to the action too, so no future
        // preference or updater refactor can silently turn Restart into Quit.
        autoUpdater.autoRunAppAfterInstall = true
        // The way out is armed BEFORE the install call, not after: if
        // quitAndInstall throws, or the quit it starts is vetoed, this still
        // fires. 2026-10-21 the user sat on a window-less, un-quittable
        // beta.71 for six hours because the fallback never ran.
        setTimeout(() => {
          // Only when Squirrel really has an update staged this session —
          // otherwise a forced exit would just close the app for nothing.
          if (!updateDownloaded && process.env.COVE_E2E_FAKE_STAGED !== '1') {
            logLine('warn', 'no staged update; not forcing exit')
            installing = false
            return
          }
          logLine('warn', 'still running after quitAndInstall — forcing exit so ShipIt can install')
          // app.exit skips the quit handlers, so run the same cleanup they do
          // (killing agent processes, stopping routines) before going.
          try {
            app.emit('will-quit', { preventDefault: () => {} })
          } catch (err) {
            logLine('warn', `cleanup threw on forced exit: ${String(err)}`)
          }
          app.exit(0)
        }, 1200)
        autoUpdater.quitAndInstall()
      } catch (err) {
        installing = false
        logLine('error', `quitAndInstall failed: ${String(err)}`)
        broadcast('update:error', `Restart failed: ${String((err as Error)?.message ?? err)}`)
      }
    })
  }
  installer = install
  ipcMain.on('update:install', install)

  if (is.dev) return
  checker = checkOnce

  // The provider retains this executor; recovery changes only its network session.
  // electron-updater exposes this runtime field but omits it from its declarations.
  executor = new RecoveringUpdateExecutor((auth, callback) =>
    autoUpdater.emit('login', auth, callback)
  )
  ;(autoUpdater as unknown as { httpExecutor: RecoveringUpdateExecutor }).httpExecutor = executor
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  // electron-updater documents this as true by default, but Squirrel's staged
  // state has repeatedly ended up with launchAfterInstallation=false on real
  // installs. Set it explicitly so "Restart to update" really restarts.
  autoUpdater.autoRunAppAfterInstall = true
  // Only pre-releases when the user asked for them; false is the default and
  // keeps a stable install on the "Latest" line.
  autoUpdater.allowPrerelease = betaUpdatesEnabled()
  autoUpdater.setFeedURL({
    provider: 'custom',
    updateProvider: VersionTagsOnlyProvider,
    owner: 'pungme',
    repo: 'superagent-desktop'
  } as never)
  // Silence was the problem: "Restart to update" doing nothing left no trace at
  // all, so the same report came back release after release with nothing to go
  // on. Log to userData/updater.log — small, local, and the first thing to read
  // next time an install doesn't take.
  const logFile = join(app.getPath('userData'), 'updater.log')
  autoUpdater.logger = {
    info: (...a: unknown[]) => logLine('info', ...a),
    warn: (...a: unknown[]) => logLine('warn', ...a),
    error: (...a: unknown[]) => logLine('error', ...a),
    debug: (...a: unknown[]) => logLine('debug', ...a)
  }
  logLine('info', 'updater started', {
    version: app.getVersion(),
    appPath: app.getAppPath(),
    packaged: app.isPackaged
  })

  // Progress for the UI: version first (percent 0), then percent as it moves.
  // Without this the stretch between "downloading" and the restart pill is a
  // silent minute-plus for a ~220MB DMG.
  let pendingVersion: string | null = null
  autoUpdater.on('update-not-available', () => {
    status = { state: 'upToDate' }
  })
  const stalled = (): void => {
    logLine('error', `${staging ? 'preparing' : 'the download of'} ${status.next} stopped`)
    late = staging
    const problem = staging
      ? 'macOS did not finish preparing the update. Check for updates to try again.'
      : 'The download stopped. Check for updates to try again.'
    downloadOver()
    status = { state: 'failed', next: status.next, problem }
    gaveUp = true
    download?.cancel()
    executor?.abortAll(silence())
    forget('downloadPromise')
    broadcast('update:error', status.problem)
  }
  autoUpdater.on('update-available', (info) => {
    gaveUp = false
    late = null
    pendingVersion = info.version
    watchDownload(STALL_LIMIT_MS, stalled)
    status = { state: 'downloading', next: info.version, percent: 0 }
    broadcast('update:progress', { version: info.version, percent: 0 })
  })
  autoUpdater.on('download-progress', (p) => {
    if (gaveUp) return
    watchDownload(STALL_LIMIT_MS, stalled)
    status = { state: 'downloading', next: pendingVersion ?? undefined, percent: p.percent }
    broadcast('update:progress', { version: pendingVersion, percent: p.percent })
  })

  const ready = (version: string): void => {
    downloadOver()
    late = null
    const news = readyVersion !== version
    updateDownloaded = true
    readyVersion = version
    status = { state: 'idle' }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('update:ready', version)
    }
    if (news && Notification.isSupported()) {
      new Notification({
        title: 'Superagent update ready',
        body: `Version ${version} will install the next time you quit — or restart now.`
      }).show()
    }
  }
  // On a Mac the download is only half: Squirrel then fetches it from electron-updater,
  // unpacks and verifies it. Until it says so, a restart would install nothing.
  const macOS = process.platform === 'darwin'
  if (macOS)
    nativeUpdater.on('update-downloaded', () => {
      const version = staging ?? late
      if (version) ready(version)
    })
  autoUpdater.on('update-downloaded', (info) => {
    // The two-hourly check hands over the same version again: it is already staged.
    if (!macOS || (updateDownloaded && readyVersion === info.version)) return ready(info.version)
    gaveUp = false
    late = null
    staging = info.version
    status = { state: 'downloading', next: info.version, percent: 100 }
    watchDownload(STAGING_LIMIT_MS, stalled)
  })

  autoUpdater.on('error', (err) => {
    const msg = String(err?.message ?? err)
    console.error('[updater]', msg)
    logLine('error', msg)
    failed(err)
    // Offline / DNS hiccup on a routine background check: log it, but don't paint
    // a red "Update failed" banner the user can't act on — it retries on its own,
    // and a manual "Check for updates" still reports the friendly version.
    if (isUpdateSessionError(err)) {
      broadcast('update:error', UPDATE_REOPEN_MESSAGE)
      return
    }
    if (isOfflineError(msg)) return
    // A release with no build for this OS yet (a Mac-only release seen from
    // Windows): nothing to update to, not a failure. It is picked up once a
    // release carries latest.yml.
    if (noBuildForThisOs(msg)) return
    // A real failure (download/signature/install) looks like "downloading forever"
    // otherwise — the restart pill never arrives and nothing says why. Surface it
    // so Settings can show it and the check button becomes the retry.
    broadcast('update:error', msg.slice(0, 200))
  })

  // "What's new" for the update banner. The auto-update feed (latest-mac.yml)
  // carries no release notes, so fetch the release body from the GitHub Releases
  // API on demand — public repo, no auth needed. Cached per version so hovering
  // the banner doesn't re-fetch, and errors return null (the banner just omits
  // the notes rather than breaking).
  const notesCache = new Map<string, string | null>()
  ipcMain.handle('update:notes', async (_e, version: string) => {
    const v = String(version || '').replace(/^v/, '')
    if (!v) return null
    if (notesCache.has(v)) return notesCache.get(v) ?? null
    try {
      const res = await fetch(
        `https://api.github.com/repos/pungme/superagent-desktop/releases/tags/v${v}`,
        { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Superagent' } }
      )
      if (!res.ok) {
        notesCache.set(v, null)
        return null
      }
      const json = (await res.json()) as { body?: string }
      const body = (json.body ?? '').trim() || null
      notesCache.set(v, body)
      return body
    } catch (err) {
      logLine('error', `notes fetch failed: ${String(err)}`)
      return null
    }
  })

  // A small delay so it doesn't compete with app startup work, then keep
  // checking: the app is left running for days, and a check only at launch
  // means a fix can sit unnoticed for just as long.
  const check = (): void => {
    checkForUpdates().catch((err) => logLine('error', String(err?.message ?? err)))
  }
  setTimeout(check, 4000)
  setInterval(check, 2 * 60 * 60 * 1000)
}

/** electron-updater's error when the release has no feed for this OS (latest.yml on Windows). */
export function noBuildForThisOs(msg: string): boolean {
  return /latest(-linux)?\.yml/i.test(msg) && /cannot find|404|not found/i.test(msg)
}
