// Before everything: what the released app will not be started with.
import { sweepHeldDownloads } from './page-downloads'
import { noAgentNear } from './login-hand'
import { watchMainEdits } from './main-edits'
import { setHandOverAsk } from './external-browser'
import { requestApprovalOutcome } from './hooks'
import { restoreKeyboard } from './keyboard-owner'
import { registerTerminalIpc } from './terminal'
import { noteLists, setSelfWindow } from './self-guard'
import { speaksFor } from './pane-caller'
import { registerContactsIpc } from './contacts'
import { registerAppleKeyIpc } from './apple-key'
import { registerBuildsIpc } from './builds'
import { popupMenu, registerCtxMenuIpc } from './ctx-menu'
import { openInSystemBrowser, registerLinkIpc } from './links'
import { requestCompact, runPendingCompact, storeSpace, takeCompactResult } from './storage-compact'
import { registerTodayIpc } from './today'
import {
  archiveProjectChecked,
  duplicateAndShow,
  moveChatToProject,
  moveChatToSpaceAndTell
} from './chat-actions'
import { registerCliUpdaterIpc, startCliAutoUpdate } from './cli-updater'
import {
  cardInfo as cleanupCardInfo,
  closeGuardMayWrite,
  cleanupRule as cleanupRuleNow,
  freshFolderCut,
  pokeFolderCleanup,
  startBulkDelete,
  bulkForPhone,
  answerFirstRun,
  deleteOneAgent,
  lookOneAgent,
  oldAgentsAsk,
  setCleanupDays,
  setBulkPhones,
  registerConductorCleanupIpc,
  startConductorCleanup,
  stopConductorCleanup
} from './conductor-cleanup'
import { registerSimCleanupIpc, setSimAgentProbe, startSimCleanup } from './sim-cleanup'
import { registerSimWatchIpc, startSimWatch } from './sim-watch'
import { registerSimLight } from './sim-light'
import './harden'
import { registerMicIpc } from './mic'
import { registerDictationIpc } from './dictation'
import { registerDictateAnywhere } from './dictate-anywhere'
import { afterLastWindow } from '../shared/last-window'
import { registerMailIpc } from './mail'
import { registerCloudIpc } from './cloud-cli'
import { registerLidAwakeIpc, releaseLidAwake } from './lid-awake'
import { QUIET } from './quiet'
import { webContents,
  app,
  shell,
  BrowserWindow,
  clipboard,
  nativeTheme,
  ipcMain,
  dialog,
  session,
  nativeImage,
  powerMonitor,
  screen
} from 'electron'
import { setBatteryProbe } from './session-git'
import { startNotifyPrefs } from './notify-prefs'
import { startGovernor, setGovernorExtras, macIsLoaded, setAgentRootsProbe, gate } from './governor'
import {
  notePersonMessage,
  processesFor,
  startReclaim,
  stopListed,
  stopOthers
} from './agent-reclaim'
import { startTempCleanup } from './temp-cleanup'
import { startFavorites, chatIsFavorite, toggleFavorite } from './favorites-schedule'
import { copyRoot } from './live-data'
import {
  lastStoreCopies,
  ownerLookup,
  startStoreCopyCleanup,
  type ScheduleDeps
} from './store-copy-schedule'
import { loadSample } from './conductor-load'
import { simBootCap } from '../shared/load-policy'
import { registerPerfIpc } from './perf-watch'
import { basename } from 'path'
import { readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { SHARED_BROWSER_PARTITION, broadcastToWindows } from './util'
import { execFile } from 'child_process'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import {
  registerBrowserIpc,
  setNoAgentNear,
  paneLog,
  releaseFocusGuard,
  returnFocusToUser,
  noteUserLeftApp,
  attachPanesOnReturn,
  watchWindowGeometry,
  allowUserFocus,
  isFocusGuardActive,
  wireAppContextMenu
} from './browser'
import { startMcpServer } from './mcp'
import {
  getChat,
  listAllChats,
  getTree,
  listSpaces,
  getFullTree,
  DEFAULT_SPACE_ID,
  activeSpaceId,
  assignSpace,
  spaceOfWorkspace,
  DESKTOP_WORKSPACE_ID,
  spaceOfChat,
  registerStoreIpc,
  setChatPinned,
  reorderPinned,
  archiveChats,
  archivedChats,
  archiveProject,
  archivedProjects,
  storageByProject,
  clearWorkspaceChats,
  kvGet,
  kvSet
} from './store'
import { detectProjectIcon, iconKvKey, DetectedIcon } from './project-icon'
import { distinctLetters, pickSpaceIcon, SpaceIcon } from '../shared/space-icon'
import { registerProjectLookIpc, setProjectLook } from './project-look-ipc'
import { isGenericIcon, okIconPng } from '../shared/project-icon-suggest'
import { mergeLegacyPartitions, sweepMergedPartitions } from './session-merge'
import { registerDesktopIpc } from './desktop'
import { registerChatBrowserTabsIpc } from './chat-browser-tabs'
import { registerDeskIpc } from './desk'
import { isKeyBoxStep } from '../shared/queued-interrupt'
import { startHookServer, registerHookIpc, hookBus, hasPendingGate, closeGates, gateTools } from './hooks'
import { setFixerStore } from './pr-autofix'
import { registerPromptLibraryIpc } from './prompt-library'
import { registerAutomationIpc } from './automation'
import { registerLoginIpc, registerLoginOffer, setAgentPidsProbe, trusted } from './logins'
import { registerKeyIpc, restoreKeyAsks, setCodexPidsProbe, setKeyMessenger } from './keys'
import { linkMacAsks } from './companion/mac-asks-live'
import { workMark } from './work-mark'
import { dropSecureAsks, setSecureAskMessenger } from './secure-ask'
import { registerRemoteIpc } from './remote/remote-ipc'
import {
  registerAgentIpc,
  killAllAgents,
  backgroundRuns,
  endedOnLimit,
  phaseOf,
  runsSomething,
  agentBus,
  findSessionByChat,
  setLiveModel,
  stopAgent,
  setTurnPrefixProbe,
  setApprovalOpenProbe,
  setQuickContext,
  startTidying,
  promisedOf,
  agentPidsOf,
  listSessions as listAgentSessions
} from './agent'
import { setBrowserPreferenceStore, noteUserMessage } from './browser-ask'
import { loopFor, registerLoops, restoreLoopsAfterUpdate, saveLoopsForUpdate } from './loops'
import { allowQuit, flushAllTranscripts } from './transcripts'
import { startGitReads } from './git-read'
import { startStoreReads } from './store-reader'
import { killAllOneShots } from './kill-tree'
import {
  startCompanionLog,
  forgetChat,
  isGenerating as chatIsGenerating,
  logBus
} from './companion/log'
import {
  registerConductorIpc,
  restoreHeldSpawns,
  conductorTurnPrefix,
  afterCompact,
  compactingBegan,
  backToRead,
  compactingGaveUp,
  forgetSentState,
  stateRead,
  setGeneratingProbe,
  setBackgroundProbe,
  setCleanupProbes,
  setCloseGuardWrite,
  setConfirmCloseProbe,
  setBulkDeleteProbe,
  setReclaimInfo,
  askAboutQuietRun,
  hasOpenApprovalFor,
  agentWaitsOnLoad,
  setLiveAgentProbe,
  setLiveModelProbe,
  setLoopProbe,
  failedAgentStopped,
  setStoppedProbe,
  setTypingProbe,
  watchConductor,
  catchUpAfterWake,
  pendingAskOf,
  restartRowFacts,
  isConductorWorker,
  sweepKeepUntilDone,
  untilDoneOf,
  untilDoneStopped,
  resumeAfterRestart,
  autoAllowState,
  setAutoAllow,
  agentsNow,
  digest as conductorDigest,
  closeForPhone
} from './conductor-tools'
import { getConductor } from './conductor-store'
import { getDb } from './store'
import { isHeldByAnother } from './sqlite-retry'
import { fromMainWindow, registerRemoteControlIpc, startRemoteControl } from './remote-control'
import {
  startCompanion,
  stopCompanion,
  registerCompanionIpc,
  companionBus,
  linkBulkDelete,
  tellMacAsks,
  pushChats
} from './companion'
import { startTray, refreshTray } from './tray'
import { registerFloatChatIpc } from './float-chat'
import { registerSkillsIpc } from './skills'
import { startRoutines, stopRoutines, registerRoutinesIpc } from './routines'
import { registerEnvironmentIpc } from './environment'
import { useBundledGit } from './git-bash'
import { useCliDirs } from './platform-shell'
import { ensureGit, initGitDownload } from './git-download'
import { registerClaudeModelsIpc } from './claude/models'
import { registerPromptLinks, promptLinksReady } from './prompt-links'
import { agyModels } from './antigravity/exec'
import {
  registerExternalBrowserIpc,
  closeExternalBrowsers,
  finishSignIn,
  allowBrowserReopen,
  browserFor
} from './external-browser'
import { registerSignInsIpc } from './sign-ins'
import { registerResetIpc } from './reset'
import { registerAccountsIpc } from './accounts'
import { registerConnectorsIpc } from './connectors'
import { registerDrafts, draftBus, draftOf } from './drafts'
import { watchScreenshots } from './screenshots'
import { signInBus } from './google-signin'
import { registerFilesIpc } from './files'
import { registerPdfScheme, handlePdfScheme } from './pdf-scheme'
import { registerUserApps } from './user-apps'
import { registerInvoices } from './invoices'
import { registerMeetings } from './meetings'
import { registerInbox } from './inbox'
import { catchAppFiles } from './user-app-share'

catchAppFiles()

registerPdfScheme()
import { registerImageSaveIpc } from './image-save'
import { startCopyShrink } from './copy-shrink'
import { cleanupMode } from '../shared/conductor-cleanup'
import { registerChatCopyIpc, copyStatus, copyStays, setChatCutProbe } from './chat-copy'
import {
  registerSimulatorIpc,
  stopAllSimStreams,
  shutDownSimulatorsOnQuit,
  stopAllSimInput,
  attachSimOwners,
  onSimulatorReleased,
  onSimulatorUnused
} from './simulator'
import { chatHoldingSimulator, knownDeviceNames } from './simulator'
import { setSimOwnerProbe } from './conductor-load'
import { buildMenu } from './menu'
import { registerSidebarKeyIpc } from './sidebar-key'
import {
  setRunningProbe,
  takeInterrupted,
  startRunningSnapshot,
  noteActivity,
  personWrote,
  resumesOf,
  resumeFromSnapshot,
  restartTurnStarted,
  recordInterrupted,
  restartPending
} from './restart-resume'
import { restartMessage } from '../shared/restart-resume'
import { unreadJob } from './user-app-own'
import { inWorktree, worktreeProject } from '../shared/worktree-path'
import { waitsOnPerson } from './person-wait'
import { agentLog } from './agent-log'
import { startAutoUpdate, isUpdateDownloaded, installUpdateNow } from './updater'
import { startMemoryWatch } from './memory-watch'
import { startHealthWatch, healthLog } from './health'
import { startStallWatch } from './stall-watch'
import { buildDiagnostics } from './diagnostics'
import { startCrashRelaunch } from './crash-relaunch'
// Last: it reaches into the companion's send path, which has to be loaded first.
import { chatToken } from './mcp-token'
import { appendChatEvent, clearIncognitoLeftovers, endIncognitoChats, kvByPrefix, purgeIncognitoChats } from './store'
import { sessionHomes } from './incognito'
import { alsoBeforeQuit } from './quit-drain'
import { hideIncognito } from './incognito-ids'
import { appHotkey, bringAppForward, registerAppHotkey } from './app-hotkey'
import { askToOpen, registerOpenRequests } from './open-request'
import {
  dotCovers,
  dotEnabled,
  dotHotkey,
  isDotWindow,
  dotWindowNumbers,
  outOfShot,
  refloatDot,
  registerDot,
  talkHotkey
} from './dot'
import {
  computerUseEnabled,
  registerComputerUseIpc,
  setComputerStop,
  setOwnProbe,
  setOwnSurfaceProbe,
  setShotCurtain,
  setStreamExclusions,
  installStreamTestHook
} from './computer-use'
import { setComputerUseProbe } from './prompts'
import { askFromDot, stopFromDot, stoppedAtOf, stoppedRecently } from './companion/rpc'
import {
  backgroundOfChat,
  runningOfChat,
  pollsOfChat,
  subAgentsOfChat,
  trackBackground,
  setSleepProbes,
  SLEEP_KEY
} from './companion/reaper'
import { chatOnScreen, registerOnScreenIpc } from './on-screen'
import { parsePsRows, runsOwnShell } from '../shared/agent-sleep'

// superagent:// links, before ready: macOS hands the link that launched the app
// over during launch (prompt-links.ts).
registerPromptLinks()
import { cleanerMayRunNow, registerDiskSweepIpc } from './disk-sweep'
import { registerDiskBiggestIpc } from './disk-biggest'
import { localPorts } from '../shared/agent-processes'
import { answerCleanup, cleanupView, registerCleanupAgentIpc } from './cleanup-agent'
import { CAPTURE_BACKING_CSS, wantsCaptureBacking } from '../shared/capture-backing'

// Must run before `ready`: it names the About panel, the menu's first submenu and
// the userData directory. Packaged builds also get this from electron-builder's
// productName, but dev runs would otherwise fall back to the package.json name.
// IDENTIFIER — never change this string. Electron derives the user-data folder
// (~/Library/Application Support/<name>) and the keychain item that encrypts
// cookies and companion secrets (<name> Safe Storage) from it. 1.7.2 changed it
// to the new spelling and every updated install came up empty: data and
// logins were still on disk, under the old name, unreachable. The visible
// brand is "Superagent"; this is not the visible brand.
app.setName('SuperAgent')

// Opt-in only: an open remote-debugging port is a live DevTools-protocol endpoint
// that bot-detection (Cloudflare et al.) flags as automation and challenges on, so
// normal dev browsing must not expose it. Set COVE_REMOTE_DEBUG=1 for CDP/tests.
if (is.dev && process.env.COVE_REMOTE_DEBUG) {
  app.commandLine.appendSwitch('remote-debugging-port', '9222')
}

// E2E tests point userData at a throwaway dir so they never touch real config.
if (process.env.COVE_USER_DATA) {
  app.setPath('userData', process.env.COVE_USER_DATA)
}

/** The app's own window: not the dot, not the remote-control banner. */
let appWindow: BrowserWindow | null = null
/** When the Dock icon was last clicked, and when the window last took focus (see 'activate'). */
let lastDockClickAt = 0

/**
 * The frame. A Mac gets the inset traffic lights over a translucent sidebar.
 * Windows has no vibrancy: a solid background in the theme's colour and the
 * system's own minimise / maximise / close buttons drawn over a 32px strip at
 * the top (`titleBarOverlay`), which the page keeps clear (html.platform-win).
 */
export const WIN_TITLEBAR_HEIGHT = 32
function winOverlay(): Electron.TitleBarOverlay {
  const dark = nativeTheme.shouldUseDarkColors
  return {
    color: dark ? '#1e1f24' : '#ffffff',
    symbolColor: dark ? '#e6e6e8' : '#1d1d1f',
    height: WIN_TITLEBAR_HEIGHT
  }
}
function windowChrome(): Electron.BrowserWindowConstructorOptions {
  if (process.platform === 'darwin')
    return {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 18, y: 18 },
      vibrancy: 'sidebar',
      visualEffectState: 'followWindow',
      transparent: false,
      backgroundColor: '#00000000'
    }
  if (process.platform === 'win32')
    return {
      titleBarStyle: 'hidden',
      titleBarOverlay: winOverlay(),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1f24' : '#f3f3f5'
    }
  return { backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1f24' : '#f3f3f5' }
}

function createWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 500,
    show: false,
    ...windowChrome(),
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // Explicit (not just relying on Electron defaults) so the renderer can never
      // reach Node — only the contextBridge `cove` API. sandbox:false is needed
      // for the Node-using preload; the window only ever loads trusted app content.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  // Focus trace. "The app jumped in front of me" has been reported repeatedly
  // and never reproduced on demand — nothing in our code raises the window
  // outside notification clicks. These lines land in pane-debug.log next to the
  // agent's actions, so the next occurrence shows what immediately preceded it.
  //
  // Releasing the focus guard (which restores the Dock icon and Mission
  // Control presence — the ONLY thing that stops a background page load from
  // raising the window, per the note by setPolicy) used to happen the instant
  // this event fired. During active browser automation, real focus flickers
  // constantly between this window and whatever else is open (a terminal, the
  // Simulator) — each flicker released the guard, and the very next automation
  // call re-engaged it, which is what a real capture showed as 70+ Dock
  // in/out cycles in two minutes: not a runaway timer, genuine fast alt-
  // tabbing hitting a guard that reacted to every single glance. The fix is
  // not to remove the guard (that brings back the window actually jumping to
  // the front, which is the bug this exists for) — it's to only release once
  // focus has actually held for a moment, so a flicker that reverses itself
  // within a couple of frames never touches the Dock at all.
  let focusSettleTimer: ReturnType<typeof setTimeout> | null = null
  mainWindow.on('focus', () => {
    paneLog('window-focus', 'window')
    mainWindow.webContents.send('app:focus', true)
    // If this focus arrived during agent work, the user didn't ask for it —
    // this is separately guarded to fire at most once per guard cycle, so it's
    // safe to run on every focus event rather than only the settled one.
    returnFocusToUser()
    // A page taken out of the window while they were away lost the keyboard: put it back.
    setTimeout(() => restoreKeyboard(mainWindow), 0)
    if (focusSettleTimer) clearTimeout(focusSettleTimer)
    focusSettleTimer = setTimeout(() => {
      focusSettleTimer = null
      // Blurred again before settling: a flicker, not a real return. Leave the
      // guard exactly as it was — nothing to undo, since releaseFocusGuard()
      // never ran for it.
      if (!mainWindow.isFocused()) return
      // The user is here, and has been for a beat — the app is frontmost, so
      // attaching the panes we kept out of the window can no longer steal
      // anything.
      releaseFocusGuard()
      attachPanesOnReturn()
    }, 250)
  })
  mainWindow.on('blur', () => {
    noteUserLeftApp()
    // The renderer can't tell: document.hasFocus() stays true in an unfocused
    // app window, so the pane's freeze-while-away has to be driven from here.
    mainWindow.webContents.send('app:focus', false)
    if (focusSettleTimer) {
      clearTimeout(focusSettleTimer)
      focusSettleTimer = null
    }
  })
  mainWindow.on('show', () => paneLog('window-show', 'window'))
  // Out of sight (minimized or hidden): the window pauses its animations. The
  // spinners of a working chat kept drawing frames nobody could see, a few
  // percent of CPU and GPU for as long as an agent worked.
  const sight = (visible: boolean) => (): void => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send('app:window-visible', visible)
  }
  mainWindow.on('minimize', sight(false))
  mainWindow.on('hide', sight(false))
  appWindow = mainWindow
  mainWindow.on('restore', sight(true))
  mainWindow.on('show', sight(true))
  // A window that starts hidden (or loses focus before the page is ready) was never said to be: the
  // page assumed it was on screen and drew frames for nobody (37 % of a core, measured). Say how it
  // really is once the page has loaded. A quiet test run's window is never shown; its specs expect
  // the page to behave as on screen, so it says "visible" unless the perf budget asks for the truth.
  // A test run's captures cannot see the sidebar's vibrancy: paint its tone underneath so they show
  // what the screen does, not a black sidebar with solid white rows (shared/capture-backing.ts).
  if (wantsCaptureBacking(process.platform, process.env))
    mainWindow.webContents.on('dom-ready', () => {
      if (!mainWindow.isDestroyed()) void mainWindow.webContents.insertCSS(CAPTURE_BACKING_CSS)
    })
  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow.isDestroyed()) return
    const pretend = QUIET && process.env.COVE_E2E_TRUE_SIGHT !== '1'
    mainWindow.webContents.send(
      'app:window-visible',
      pretend || (mainWindow.isVisible() && !mainWindow.isMinimized())
    )
    if (!pretend) mainWindow.webContents.send('app:focus', mainWindow.isFocused())
  })
  let reloads: number[] = []
  mainWindow.webContents.on('render-process-gone', (_e, d) => {
    healthLog(`CRASH main window renderer gone: reason=${d.reason} exit=${d.exitCode}`)
    // A crashed or killed page left a white window until the app was quit. Load it again (the
    // conversations are saved), unless it keeps crashing: three in a minute is left alone.
    if (d.reason === 'clean-exit' || mainWindow.isDestroyed()) return
    const now = Date.now()
    reloads = reloads.filter((t) => now - t < 60_000)
    if (reloads.length >= 3) return
    reloads.push(now)
    setTimeout(() => {
      if (!mainWindow.isDestroyed()) mainWindow.webContents.reload()
    }, 500)
  })
  mainWindow.on('unresponsive', () => healthLog('HANG main window unresponsive'))
  mainWindow.on('responsive', () => healthLog('main window responsive again'))
  mainWindow.on('ready-to-show', () => {
    // Tooling relaunches (screenshot/verification loops) must never steal focus
    // from whatever the user is doing — a maximized window shoving itself
    // forward on every dev restart reads as the app misbehaving.
    if (process.env.COVE_NO_FOCUS) {
      mainWindow.showInactive()
      return
    }
    // Open filling the screen (maximized, keeping the menu bar/traffic lights) so
    // the app isn't a small window on every launch.
    mainWindow.maximize()
    mainWindow.show()
  })

  // Right-click in the app itself: images copied or saved, text cut and pasted.
  wireAppContextMenu(mainWindow)

  // Web links the window did not route itself (links.ts records them in a test run instead of
  // opening the person's browser); mailto:, deep links and the rest go to the system as before.
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (!openInSystemBrowser(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // The app shell must never navigate away (a dragged URL/file or a stray link
  // would otherwise white-screen the app). Allow same-origin (dev HMR reloads,
  // SPA) and send any cross-origin navigation to the system browser instead.
  mainWindow.webContents.on('will-navigate', (e, url) => {
    try {
      if (new URL(url).origin !== new URL(mainWindow.webContents.getURL()).origin) {
        e.preventDefault()
        if (!openInSystemBrowser(url)) void shell.openExternal(url)
      }
    } catch {
      e.preventDefault()
    }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // Resized, moved, fullscreened, zoomed, or dragged to another display: every
  // one of those moves a native pane's slot without the renderer noticing.
  watchWindowGeometry(mainWindow)

  return mainWindow
}

/** Test runs only: a line said in a chat, written where search reads from. */
function saidInChat(chatId: string, role: 'user' | 'assistant', text: string): void {
  appendChatEvent(chatId, role, { kind: role, text })
}

// Reads of git start in a worker, not on this thread (git-read.ts).
startGitReads(join(__dirname, 'git-read-worker.js'))
// The store's long reads (search, Statistics, storage) run in a thread too (store-reader.ts).
startStoreReads(join(__dirname, 'store-read-worker.js'))

app.whenReady().then(async () => {
  handlePdfScheme()
  // Windows: the installer's own Git (git-bash for Claude Code) before any agent or probe starts.
  initGitDownload(app.getPath('userData'))
  useCliDirs() // Windows: Claude's and npm's folders on PATH
  useBundledGit()
  // No Git on this PC: fetch it now, so it is ready (or shown progressing) by setup.
  void ensureGit()
  electronApp.setAppUserModelId('dev.cove.app')
  // A compaction asked for in Settings runs now, before anything opens the stores.
  await runPendingCompact(app.getPath('userData'))

  // Electron denies permission requests by default, which would silently break
  // push-to-talk dictation. Only the microphone is granted, and only to our own
  // renderer — pages in the browser pane get nothing.
  const ownUi = process.env['ELECTRON_RENDERER_URL'] ?? 'file://'
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    const isOwnUi = contents.getURL().startsWith(ownUi)
    callback(isOwnUi && permission === 'media')
  })

  // Theme (drives the sidebar vibrancy). The renderer sends the user's choice;
  // default to following the system until it does.
  nativeTheme.themeSource = 'system'
  ipcMain.on('theme:set', (_e, source: 'system' | 'light' | 'dark') => {
    nativeTheme.themeSource = source
  })
  // Windows: the caption buttons and the frame follow the theme.
  if (process.platform === 'win32')
    nativeTheme.on('updated', () => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (w.isDestroyed() || w !== appWindow) continue
        try {
          w.setTitleBarOverlay(winOverlay())
          w.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1e1f24' : '#f3f3f5')
        } catch {
          /* a window without an overlay */
        }
      }
    })

  // Copy through Electron's own clipboard, not navigator.clipboard: the Web API
  // rejects (silently) whenever the document isn't focused — which it often
  // isn't here, since the native browser/simulator pane holds focus. This one
  // always lands.
  ipcMain.on('clipboard:write', (_e, text: string) => clipboard.writeText(text))

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerBrowserIpc()
  setNoAgentNear(noAgentNear)
  // The stores open, or the person is told why. registerStoreIpc already waits ~8 s for another
  // program holding the files (a backup, a copy tool: sqlite-retry.ts); if it still is, the person
  // is told that in plain words and can try again, quit or look at the folder.
  for (;;) {
    try {
      await registerStoreIpc()
      break
    } catch (error) {
      // The data file would not open (damaged, locked, or a migration failed). Without this the
      // app sat in the Dock with no window and no word why.
      healthLog(`CRASH the store would not open: ${(error as Error)?.stack ?? error}`)
      const held = isHeldByAnother(error)
      const buttons = held
        ? ['Try again', 'Quit', 'Show the data folder']
        : ['Quit', 'Show the data folder']
      const choice =
        !app.isPackaged && process.env.COVE_E2E_STORE_ANSWER === 'quit'
          ? buttons.indexOf('Quit')
          : dialog.showMessageBoxSync({
              type: held ? 'warning' : 'error',
              message: held
                ? "Another program is holding Superagent's data file"
                : 'Superagent could not open its data',
              detail: held
                ? 'Something else has cove.db open right now (for example a backup or a copy tool), ' +
                  'so Superagent cannot write to it. Nothing was changed. Close that program or wait ' +
                  `for it to finish, then try again.\n\n(${(error as Error)?.message ?? error})`
                : `${(error as Error)?.message ?? error}\n\nNothing was changed. Quit and open it again; if this ` +
                  'keeps happening, show the data folder and send the file cove.db with this message.',
              buttons,
              defaultId: 0
            })
      if (buttons[choice] === 'Try again') continue
      if (buttons[choice] === 'Show the data folder')
        shell.showItemInFolder(app.getPath('userData'))
      app.exit(1)
      return
    }
  }
  registerPromptLibraryIpc()
  registerDesktopIpc()
  registerChatBrowserTabsIpc()
  registerDeskIpc()
  registerImageSaveIpc()
  registerHookIpc(trusted)
  startNotifyPrefs()
  registerAutomationIpc()
  registerLoginIpc(isDotWindow)
  registerLoginOffer()
  registerKeyIpc()
  setKeyMessenger((chatId, text) => askFromDot(chatId, text, [], 'superagent'))
  setSecureAskMessenger((chatId, text) => askFromDot(chatId, text, [], 'superagent'))
  registerRemoteIpc(isDotWindow)
  registerTerminalIpc(isDotWindow)
  setAgentPidsProbe(agentPidsOf)
  setCodexPidsProbe((chatId) => agentPidsOf(chatId, 'codex'))
  // The built-in pane took the agent's hands off for a Google sign-in (or Google
  // refused anyway): the pane says so.
  signInBus.on('changed', (paneId: string, on: boolean, refused: boolean) =>
    broadcastToWindows('browser:hands-off', { paneId, on, refused })
  )
  registerAgentIpc()
  registerOnScreenIpc()
  startMemoryWatch()
  startHealthWatch()
  startStallWatch(join(__dirname, 'stall-watch-worker.js'), join(app.getPath('userData'), 'memory.log'))
  startCrashRelaunch()
  registerLoops()
  // Must attach before any session starts: it is what the phone reads from.
  startCompanionLog()
  // Heavy jobs (builds, test suites, installs) share a few slots; results give them back.
  startGovernor(agentBus, { get: kvGet, set: kvSet })
  // PR auto-fix chats armed before a restart keep their push guard (main/pr-autofix.ts).
  setFixerStore({ get: kvGet, set: kvSet })
  // Heavy work an agent runs without a slot (a script's xcodebuild, a render) counts against the limits.
  setAgentRootsProbe(() => {
    const m = new Map<string, number[]>()
    for (const s of listAgentSessions())
      if (s.chatId && !m.has(s.chatId)) m.set(s.chatId, agentPidsOf(s.chatId))
    return m
  })
  // Settings → Advanced: what Superagent costs; a dev warning when timers or watchers keep growing.
  registerPerfIpc()
  registerSkillsIpc()
  registerFloatChatIpc()
  registerRoutinesIpc()
  registerConductorIpc()
  registerConductorCleanupIpc()
  // An agent whose folder was cleaned up gets a fresh one on its next message: the Conductor says so.
  setChatCutProbe(freshFolderCut)
  // A finished agent's untouched worktrees become links again. Never on a copy of real data: its
  // chats point at real folders.
  if (cleanupMode(process.env, app.isPackaged).mode === 'on')
    startCopyShrink(agentBus, {
      cwdOf: (id) => getChat(id)?.cwd,
      running: () => listAgentSessions().flatMap((s) => (s.chatId ? [s.chatId] : [])),
      chatCwds: () =>
        (
          getDb().prepare("SELECT cwd FROM chats WHERE cwd IS NOT NULL AND cwd <> ''").all() as {
            cwd: string
          }[]
        ).map((r) => r.cwd),
      log: healthLog
    })
  setCleanupProbes({ cardInfo: cleanupCardInfo, poke: pokeFolderCleanup, rule: cleanupRuleNow })
  // Nothing automatic closes an agent with unsaved work: its folder is settled first (close-guard).
  setCloseGuardWrite(closeGuardMayWrite)
  // The person's own Close on a card that still holds work asks first, naming what would be left.
  setConfirmCloseProbe(async (c) => {
    const win = BrowserWindow.getAllWindows().find((w) => !isDotWindow(w)) ?? null
    if (!win) return false
    const opts = {
      type: 'warning' as const,
      buttons: [c.keep, c.close],
      defaultId: 0,
      cancelId: 0,
      message: c.title,
      detail: c.detail
    }
    const { response } = await dialog.showMessageBox(win, opts)
    return response === 1
  })
  setBulkDeleteProbe((ws, filter) => startBulkDelete(ws, filter, 'agent'))
  // The same question on every phone, answered there or here (conductor-bulk-asks.ts).
  setBulkPhones(linkBulkDelete(bulkForPhone.state))
  // The Mac's other questions: closing or deleting an agent from the phone, and the clean-up cards.
  linkMacAsks(
    {
      ...closeForPhone,
      deleteOne: deleteOneAgent,
      lookOne: lookOneAgent,
      workMark: (chatId) => workMark(getChat(chatId)?.cwd),
      cleanupCard: () => cleanupView().card,
      answerCleanup,
      oldAgents: oldAgentsAsk,
      answerOldAgents: answerFirstRun,
      setDays: setCleanupDays
    },
    tellMacAsks
  )
  // Main gets the Conductor's state and its memory index in front of every message.
  setTurnPrefixProbe(conductorTurnPrefix)
  watchMainEdits(agentBus)
  // A compacted Main gets its state in full again and one quiet line (shared/conductor-slash.ts).
  agentBus.on(
    'compacted',
    ({ chatId, pre, post }: { chatId?: string; pre?: number; post?: number }) => {
      if (chatId) afterCompact(chatId, pre, post)
    }
  )
  // What of the state block its conversation still holds decides how much the next one says (conductor-tools.ts).
  agentBus.on('compacting', ({ chatId }: { chatId?: string }) => chatId && compactingBegan(chatId))
  agentBus.on('compacting-ends', ({ chatId }: { chatId?: string }) => chatId && compactingGaveUp(chatId))
  agentBus.on('all-read', ({ chatId }: { chatId?: string }) => chatId && stateRead(chatId))
  agentBus.on('unread', ({ chatId }: { chatId?: string }) => chatId && backToRead(chatId))
  agentBus.on('started', ({ chatId, resume }: { chatId?: string; resume?: string }) => chatId && backToRead(chatId, resume ?? null))
  agentBus.on('resume-lost', ({ chatId }: { chatId?: string }) => chatId && forgetSentState(chatId))
  // In the log, so every phone shows it; the window has its own line with the seconds (WaitingLine).
  agentBus.on('waits-for-room', ({ chatId, text }: { chatId: string; text: string }) => {
    void import('./companion/log').then(({ record }) => record(chatId, { kind: 'notice', text }))
  })
  // Conductors make room between turns while the person is quiet (shared/tidy.ts).
  startTidying()
  // Agents started while the Mac was busy are still held after a restart; booted simulators are
  // named and matched to their agent in Main's state block.
  restoreHeldSpawns()
  // Key boxes left open when the app stopped are open again (main/keys.ts).
  setSimOwnerProbe((udid) => {
    const chatId = chatHoldingSimulator(udid)
    if (!chatId) return null
    let name: string | undefined
    for (const [n, id] of knownDeviceNames()) if (id === udid) name = n
    return { chatId, name }
  })
  // A perf run shows every open agent as working (the moving lights) without running any agent.
  // Test-only: COVE_E2E_* is stripped from a packaged build (harden.ts).
  setGeneratingProbe(
    !app.isPackaged && process.env.COVE_E2E_FAKE_WORKING === '1' ? () => true : chatIsGenerating
  )
  setStoppedProbe((id) => stoppedRecently(id), stoppedAtOf)
  // The kept questions first: a card that only ran out could be put up again.
  const dropQuestions = (chatId: string, closed?: string[]): void => {
    closed?.push(...gateTools(chatId))
    dropSecureAsks(chatId)
    closeGates(chatId)
  }
  // A cut that takes over goes on with a new message; any other is a Stop.
  agentBus.on('interrupted', (p: { chatId?: string; takingOver?: boolean; closed?: string[] }) => {
    if (p.chatId && !p.takingOver) {
      untilDoneStopped(p.chatId)
      failedAgentStopped(p.chatId)
      // Its open questions go too: a yes later would start the agent the person stopped.
      dropQuestions(p.chatId, p.closed)
    }
  })
  // Stop with no agent running, and Stop while a "stop, and do this instead" was still ending.
  agentBus.on('stopped-idle', (p: { chatId: string; heard?: { on: boolean } }) => {
    dropQuestions(p.chatId)
    // The phone's Stop is then answered with yes, not "no running agent".
    if (failedAgentStopped(p.chatId) && p.heard) p.heard.on = true
    if (untilDoneOf(p.chatId).on) {
      untilDoneStopped(p.chatId)
      if (p.heard) p.heard.on = true
    }
  })
  setLoopProbe((id) => loopFor(id)?.paused === false)
  // No background git fetch on battery (session-git.ts).
  setBatteryProbe(() => powerMonitor.isOnBatteryPower())
  {
    // The person is typing to a chat: a draft written in the last two minutes that is not empty.
    const typedAt = new Map<string, number>()
    draftBus.on('changed', (d: { chatId: string }) => typedAt.set(d.chatId, Date.now()))
    setTypingProbe((id) => Date.now() - (typedAt.get(id) ?? 0) < 120_000 && !!draftOf(id).trim())
  }
  trackBackground()
  setBackgroundProbe(backgroundOfChat, subAgentsOfChat, runningOfChat, pollsOfChat)
  // hasPendingGate knows every approval but the key boxes.
  setQuickContext({ saved: (id) => conductorDigest(id, 12), live: agentsNow })
  setApprovalOpenProbe((id, tool) => hasPendingGate(id) || (isKeyBoxStep(tool) && hasOpenApprovalFor(id)))
  // Idle agents sleep (shared/agent-sleep.ts): what the sleeper in companion/reaper.ts cannot see.
  setSleepProbes({
    setting: () => kvGet(SLEEP_KEY),
    approval: (id) => hasOpenApprovalFor(id) || hasPendingGate(id),
    slot: (id) => gate.stateOf(id) !== null,
    waitsOnLoad: agentWaitsOnLoad,
    shown: chatOnScreen,
    resuming: (id) => restartPending(id),
    ownShells: (chatIds) =>
      new Promise((resolve, reject) =>
        execFile(
          '/bin/ps',
          ['-axo', 'pid=,ppid=,args='],
          { maxBuffer: 16 * 1024 * 1024, timeout: 8000, env: { ...process.env, LC_ALL: 'C' } },
          (err, out) => {
            if (err) return reject(err)
            const rows = parsePsRows(String(out))
            resolve(new Set(chatIds.filter((c) => runsOwnShell(rows, agentPidsOf(c)))))
          }
        )
      ),
    // Test-only: COVE_E2E_* is stripped from a packaged build (harden.ts).
    ...(!app.isPackaged && process.env.COVE_E2E_SLEEP_MS
      ? { afterMs: () => Number(process.env.COVE_E2E_SLEEP_MS) }
      : {})
  })
  setLiveAgentProbe((id) => findSessionByChat(id) !== undefined)
  setLiveModelProbe((id, model) => setLiveModel(id, model))
  watchConductor(logBus, hookBus)
  // Only now: the Conductor's card has what the watcher heard (a box left open stood in its chat alone).
  restoreKeyAsks()
  // A sleeping Mac runs no timers: on wake the Conductor's watcher catches up at once, and agents
  // that stopped on the network are tried again (2026-12-11: a send died overnight, nobody looked).
  powerMonitor.on('resume', () => void catchUpAfterWake())
  // Old finished agents: looked at once a day while the Mac is idle and calm (never at launch, never
  // in a test run).
  startConductorCleanup({
    busy: (id) => chatIsGenerating(id) || findSessionByChat(id) !== undefined,
    working: (id) => chatIsGenerating(id) || backgroundOfChat(id) > 0,
    sleep: (id) => {
      const s = findSessionByChat(id)
      if (s) stopAgent(s.id, 'asleep: before delete', { quiet: true })
    }
  })
  registerContactsIpc()
  registerBuildsIpc()
  registerAppleKeyIpc()
  registerCtxMenuIpc()
  registerLinkIpc()
  registerEnvironmentIpc()
  registerOpenRequests()
  registerDot()
  registerMicIpc()
  registerDictationIpc()
  registerDictateAnywhere()
  registerAppHotkey({
    window: () => (appWindow && !appWindow.isDestroyed() ? appWindow : null),
    create: () => void createWindow(),
    wanted: allowUserFocus
  })
  setHandOverAsk((pane, browser, what, signal) => {
    const [ws, chat] = pane.split('::')
    return requestApprovalOutcome(
      ws,
      chat ?? pane,
      browser,
      what,
      'handoff',
      undefined,
      false,
      signal
    )
  })
  registerComputerUseIpc()
  setComputerUseProbe(computerUseEnabled)
  setOwnSurfaceProbe(dotCovers)
  setSelfWindow(() => (appWindow && !appWindow.isDestroyed() ? appWindow : null))
  ipcMain.on('agent:lists', (e, open: unknown) => {
    if (speaksFor(e, appWindow)) noteLists(e.sender, open === true)
  })
  setShotCurtain(outOfShot)
  setStreamExclusions(dotWindowNumbers)
  installStreamTestHook()
  setOwnProbe({
    focused: () => BrowserWindow.getFocusedWindow() !== null,
    shortcuts: () =>
      [dotHotkey().hotkey, talkHotkey().hotkey, appHotkey().hotkey].filter((k) => k && k !== 'none')
  })
  // ⌥Esc, or turning it off, stops the agents that were using the Mac.
  setComputerStop((chatId) => void stopFromDot(chatId))
  // Remote control (a phone working this Mac): off until switched on here.
  registerRemoteControlIpc(isDotWindow, refloatDot)
  startRemoteControl()
  registerLidAwakeIpc()
  registerDiskSweepIpc()
  registerDiskBiggestIpc()
  registerCleanupAgentIpc((e) => fromMainWindow(e, isDotWindow))
  registerMailIpc()
  registerCloudIpc()
  registerClaudeModelsIpc()
  // Antigravity's line-up, asked of `agy models` up front like Claude's: the
  // session only waits 1.5 s for it at start, and the CLI is often slower, so a
  // chat's picker offered Default alone. Warmed after launch (finding `agy` asks
  // a login shell), so the first open and the phone's sessions have it.
  ipcMain.handle('agy:models', () => agyModels())
  setTimeout(() => void agyModels(), 8_000)
  setBrowserPreferenceStore({ get: kvGet, set: kvSet })
  registerExternalBrowserIpc(icon)
  // What the user last said in each chat: their own "use my Brave" lets the
  // agent's browser_use switch without asking first (browser-ask.ts).
  agentBus.on(
    'user',
    ({ chatId, workspaceId, text, source }: { chatId?: string; workspaceId?: string; text?: string; source?: string }) => {
      // A message from the user, on the Mac or the phone, means they're back from any sign-in
      // window: hand the browser back to the agent without being asked. Only their own: with agents
      // running, a notice or a Conductor's send closed the window while they were still typing in it.
      if (noteUserMessage(chatId, text, source)) {
        finishSignIn()
        if (workspaceId && chatId) allowBrowserReopen(browserFor(`${workspaceId}::${chatId}`))
      }
      // The person's own words (not a Conductor send or a [Superagent] notice): their click on "Stop".
      if (chatId) notePersonMessage(chatId, String(text ?? ''), source)
    }
  )
  registerSignInsIpc()
  registerResetIpc()
  registerAccountsIpc()
  registerConnectorsIpc()
  registerDrafts()
  registerUserApps()
  registerInvoices()
  registerMeetings(() => (appWindow && !appWindow.isDestroyed() ? appWindow : null))
  registerInbox()
  void watchScreenshots()
  registerFilesIpc()
  registerChatCopyIpc()
  registerSimulatorIpc()
  attachSimOwners(
    {
      load: () => kvGet('sim.owners'),
      save: (json) => kvSet('sim.owners', hideIncognito(json)),
      log: healthLog
    },
    (chatId) => !!getChat(chatId),
    kvByPrefix('cove.simDevice:')
  )
  buildMenu()
  registerSidebarKeyIpc()
  startHookServer()
  startRoutines()
  alsoBeforeQuit(() => endIncognitoChats(sessionHomes(app.getPath('userData'))))
  // Downloads nobody said yes to, from any chat.
  try {
    sweepHeldDownloads()
  } catch (e) {
    console.error('download sweep failed', e)
  }
  // Incognito chats do not outlive a session: any a crash left are gone now, with
  // the agents' own logs of them (and of the ones the last quit left behind).
  try {
    const homes = sessionHomes(app.getPath('userData'))
    purgeIncognitoChats(homes)
    clearIncognitoLeftovers(homes)
  } catch (e) {
    console.error('incognito sweep failed', e)
  }
  // The phone companion: an outbound relay connection that stays up.
  registerCompanionIpc((e) => fromMainWindow(e, isDotWindow))
  startCompanion()
  // Claude Code is kept current: the model picker is only as new as the CLI.
  registerCliUpdaterIpc()
  registerTodayIpc()
  startCliAutoUpdate()
  // Simulators agents leave behind: cleared by hand from Settings, or by themselves once idle.
  registerSimCleanupIpc()
  // A conversation's simulator is in use while its agent runs.
  // A conversation's simulator is in use while its agent is in a turn (sim-idle.ts).
  setSimAgentProbe((chatId) => chatIsGenerating(chatId))
  startSimCleanup()
  // Favorites: the star over IPC and the daily sweep of chats you worked in (favorites-schedule.ts).
  startFavorites()
  // Superagent's own leftovers in $TMPDIR (temp-cleanup.ts): scratch after 3 hours, pasted images after a
  // week, never what the Conductor's memory names, never another app's.
  startTempCleanup({
    memory: () => {
      try {
        return (
          getDb().prepare('SELECT text FROM conductor_memory').all() as { text: string }[]
        ).map((r) => r.text)
      } catch {
        return []
      }
    },
    busy: () => !cleanerMayRunNow(loadSample().busy === true),
    log: healthLog
  })
  // Copies of the stores that agents leave under .superagent/ (and Xcode builds of agent folders that are
  // gone): removed when the agent is closed or after a day unused (store-copy-cleanup.ts). Never the live stores.
  {
    const copyDeps: ScheduleDeps = {
      projects: () => {
        try {
          return (getDb().prepare('SELECT path FROM workspaces').all() as { path: string }[]).map(
            (r) => r.path
          )
        } catch {
          return []
        }
      },
      liveDirs: [app.getPath('userData')],
      extraRoots: [copyRoot()],
      ownerOf: ownerLookup({
        byId: (id) =>
          getDb()
            .prepare('SELECT conductorClosedAt AS closedAt FROM chats WHERE id = ?')
            .all(id) as { closedAt: number | null }[],
        byCopy: (name) =>
          getDb()
            .prepare(
              'SELECT conductorClosedAt AS closedAt FROM chats WHERE cwd LIKE ? OR cwd LIKE ?'
            )
            .all(`%/.worktrees/${name}%`, `%\\.worktrees\\${name}%`) as {
            closedAt: number | null
          }[]
      }),
      busy: () => !cleanerMayRunNow(loadSample().busy === true),
      kv: { get: kvGet, set: kvSet },
      log: healthLog
    }
    startStoreCopyCleanup(copyDeps)
    ipcMain.handle('storage:store-copies', () => lastStoreCopies(copyDeps.kv))
  }
  {
    // Superagent frees what an agent leaves (processes it started, its simulators) when the agent is
    // done, idle for 5 min, closed or killed; the cards and the Mac popover say how much.
    const { shutDownSimulatorsOf, releaseStaleClaims, bootWaiting, bootedByChat, bootedCount } =
      await import('./sim-cleanup')
    const { startSimHandoff, simHoldLines, waitsForSim, freeSimulatorOf, joinTests, endJoinedTests, simulatorUnused, registerSimFloatIpc, startSimLine, afterRelease } =
      await import('./sim-handoff')
    startSimHandoff(agentBus)
    // The line for a simulator: kept across restarts, and the next agent is told when it is its turn.
    startSimLine({
      load: () => kvGet('sim.line') ?? undefined,
      save: (json) => kvSet('sim.line', hideIncognito(json)),
      loadRuns: () => kvGet('sim.joined') ?? undefined,
      saveRuns: (json) => kvSet('sim.joined', hideIncognito(json)),
      tell: (chatId, text) => askFromDot(chatId, text, [], 'superagent'),
      stopped: stoppedRecently,
      stoppedAt: stoppedAtOf,
      limited: endedOnLimit,
      turnAt: (chatId) => phaseOf(chatId)?.turnAt ?? 0,
      background: backgroundRuns,
      askAbout: askAboutQuietRun,
      runs: runsSomething
    })
    onSimulatorReleased(afterRelease)
    onSimulatorUnused(simulatorUnused)
    registerSimFloatIpc()
    const reclaim = startReclaim(agentBus, {
      generating: chatIsGenerating,
      approvalOpen: hasOpenApprovalFor,
      shutSims: async (chatId) => {
        const n = (await shutDownSimulatorsOf(chatId)).length
        // Finished, closed or killed: its claim on a simulator goes with the simulator.
        void releaseStaleClaims().catch(() => [])
        return n
      },
      tell: (chatId, text) => askFromDot(chatId, text, [], 'superagent'),
      openPorts: () => localPorts(webContents.getAllWebContents().filter((w) => !w.isDestroyed()).map((w) => w.getURL()))
    })
    setReclaimInfo({
      freedOf: (id) => reclaim?.freedOf(id) ?? null,
      held: () => reclaim?.held() ?? [],
      simsHeldAll: () => bootedByChat(),
      simHoldLines,
      waitsForSim,
      freeSim: freeSimulatorOf,
      joinTests,
      endJoinedTests,
      processes: processesFor,
      stop: (list, pids) => stopListed(list, pids),
      stopOthers
    })
    setGovernorExtras({
      freed: () => reclaim?.totals() ?? { sims: 0, procs: 0 },
      sims: () => ({ booted: bootedCount(), max: simBootCap(loadSample().busy === true) }),
      bootWaiting
    })
  }
  // A simulator whose SpringBoard crashes in a loop is restarted; the pop-ups can be hidden.
  registerSimWatchIpc()
  registerSimLight()
  startSimWatch()
  // Menu-bar presence while a phone is paired; follows pairing/relay changes.
  // Quiet tests leave the menu bar alone too.
  // A hidden run has no menu-bar icon, except one that is about the Dot's icon.
  if (!QUIET || process.env.COVE_E2E_DOT === '1') startTray()
  companionBus.on('state', refreshTray)

  // Which Superagent this is. Worth surfacing now that builds auto-update in the
  // background — otherwise there's no way to tell what you're running, or to say
  // so in a bug report.
  ipcMain.handle('app:version', () => app.getVersion())

  // Right-click a chat row: clear (wipe transcript + session, keep the row) or delete.
  // Keep / Throw away, shared by the context menu and the in-chat buttons. The
  // words branch/worktree/merge never appear — the user keeps a chat's changes
  // or throws them away.
  const askKeep = async (
    win: BrowserWindow,
    p: { chatId: string; workspaceId: string; projectPath: string; wtPath: string }
  ): Promise<void> => {
    // A chat with a copy of several repos lands in each one it changed, so say
    // which: "the project" is three repos there, and two of them may be untouched.
    const repos = (await copyStatus(p.projectPath, p.wtPath).catch(() => null))?.repos ?? []
    const stays = copyStays(p.wtPath, [p.chatId])
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Keep', 'Cancel'],
      defaultId: 0,
      message: "Keep this chat's changes?",
      detail:
        (repos.length > 1
          ? `They'll be added to ${listNames(repos)}, as one change in each. The chat closes.`
          : repos.length === 1
            ? `They'll be added to ${repos[0]} as one change. The chat closes.`
            : "They'll be added to the project as one change. The chat closes.") +
        (stays ? ` ${stays} Everything changed there is added, whichever chat did it.` : '')
    })
    if (response === 0) win.webContents.send('chat:merge-worktree', { ...p, told: !!stays })
  }
  const listNames = (names: string[]): string =>
    names.length <= 2
      ? names.join(' and ')
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  const askThrowAway = async (
    win: BrowserWindow,
    p: { chatId: string; workspaceId: string }
  ): Promise<void> => {
    const cwd = getChat(p.chatId)?.cwd
    const stays = cwd && inWorktree(cwd) ? copyStays(cwd, [p.chatId]) : undefined
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: [stays ? 'Delete chat' : 'Throw away', 'Cancel'],
      defaultId: 1,
      message: stays
        ? "This chat's changes can't be thrown away. Delete the chat only?"
        : "Throw away this chat's changes?",
      detail: stays
        ? `${stays} The conversation can't be brought back.`
        : "Everything it did is deleted. This can't be undone."
    })
    if (response === 0) win.webContents.send('chat:throw-away', { ...p, told: !!stays })
  }
  ipcMain.on(
    'chat:keep-request',
    (e, p: { chatId: string; workspaceId: string; projectPath: string; wtPath: string }) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (win) void askKeep(win, p)
    }
  )
  ipcMain.on('chat:throw-request', (e, p: { chatId: string; workspaceId: string }) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (win) void askThrowAway(win, p)
  })
  // Dragged out of its project (onto Chats, say). Lives here rather than in
  // store.ts so the store keeps out of the agent's business: the session goes
  // with the folder it ran in, so the next message re-seeds the new one with
  // the conversation so far.
  // A whole project (chat-archive.ts): refused while anything in it runs, and the window says why
  // (`project:archive-refused`, the same toast as the archive itself). Menu, ⋯ and ⌘K come here.
  ipcMain.handle('project:archive', (_e, wsId: unknown, archived: unknown) =>
    archived ? archiveProjectChecked(String(wsId)) : { ok: archiveProject(String(wsId), false) }
  )
  ipcMain.handle('project:archived-list', () => archivedProjects())
  // Archive or bring back chats (store.ts archiveChats); the Archived view's list.
  ipcMain.handle('chat:archive', (_e, chatIds: unknown, archived: unknown) =>
    Array.isArray(chatIds)
      ? archiveChats(chatIds.map(String).slice(0, 500), Boolean(archived))
      : []
  )
  ipcMain.handle('chat:archived-list', () => archivedChats())
  ipcMain.handle('chat:reorder-pinned', (_e, chatIds: string[]) => {
    if (!Array.isArray(chatIds)) return
    reorderPinned(chatIds.map(String))
    pushChats()
  })
  ipcMain.handle('chat:move-to-workspace', (_e, chatId: string, toWorkspaceId: string) =>
    moveChatToProject(String(chatId), String(toWorkspaceId))
  )
  // Deleting a chat that still has unkept changes: the renderer asks here for
  // the three-way native dialog before anything happens.
  ipcMain.handle('chat:confirm-unkept', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return 'cancel'
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Keep', 'Throw away', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      message: "This chat has changes you haven't kept.",
      detail: 'Keep adds them to the project as one change. Throw away deletes them.'
    })
    return response === 0 ? 'keep' : response === 1 ? 'throw' : 'cancel'
  })

  /**
   * Replace the Dock icon of the running app.
   *
   * The renderer draws it (see app-icon.ts) and hands over PNG bytes; null puts
   * the real one back. Only the Dock changes — Finder and Spotlight read the
   * icon out of the signed bundle, and rewriting that would break the
   * signature, so a custom icon is a thing you see while the app runs.
   */
  ipcMain.handle('app:set-icon', (_e, png: Uint8Array | null) => {
    if (!app.dock) return false
    if (!png || png.length === 0) {
      // No image puts the bundle's own icon back, drawn by the system the way
      // it draws every other app's. (Electron accepts null here; its types do
      // not say so.) Handing over icon.png instead showed it edge to edge, a
      // size larger than its neighbours in the Dock.
      app.dock.setIcon(null as unknown as Electron.NativeImage)
      return true
    }
    const img = nativeImage.createFromBuffer(Buffer.from(png))
    if (img.isEmpty()) return false
    app.dock.setIcon(img)
    return true
  })

  ipcMain.handle('chat:duplicate', (e, chatId: string) =>
    BrowserWindow.fromWebContents(e.sender) ? duplicateAndShow(String(chatId)) : null
  )

  // The chat menu's Move to Workspace, and the same call for a test (chat-actions.ts).
  ipcMain.handle('chat:move-to-space', (e, chatId: string, spaceId: string) =>
    BrowserWindow.fromWebContents(e.sender)
      ? moveChatToSpaceAndTell(String(chatId), String(spaceId))
      : false
  )

  ipcMain.on(
    'chat:menu',
    (e, chatId: string, workspaceId: string, cwd?: string | null, unread?: boolean) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win) return
      const template: Electron.MenuItemConstructorOptions[] = []
      // Split view: put it in a window beside the conversation on screen.
      template.push(
        {
          label: 'Open in Split',
          click: () => win.webContents.send('chat:open-beside', { chatId, workspaceId })
        },
        { type: 'separator' }
      )
      // Put it under another project, or out into Chats. A chat working in its
      // own copy of a project (a branch) stays with that project.
      const ownCopy = Boolean(cwd && inWorktree(cwd))
      const targets = [
        ...(workspaceId === DESKTOP_WORKSPACE_ID
          ? []
          : [{ id: DESKTOP_WORKSPACE_ID, name: 'Chats' }]),
        ...getTree()
          .flatMap((g) => g.workspaces)
          .filter((w) => w.kind === 'app' && w.id !== workspaceId && w.id !== DESKTOP_WORKSPACE_ID)
          .map((w) => ({ id: w.id, name: w.name }))
      ]
      template.push({
        label: 'Move to',
        enabled: !ownCopy && targets.length > 0,
        submenu: targets.map((t) => ({
          label: t.name,
          click: () => win.webContents.send('chat:move-request', { chatId, workspaceId: t.id })
        }))
      })
      // File it under another workspace (work, hobby…): it leaves this one's Chats and
      // Favorites and shows up in that one's. Running agents keep running.
      {
        const spaces = listSpaces()
        const here = spaceOfChat(chatId)
        template.push({
          label: 'Move to Workspace',
          enabled: !ownCopy && spaces.length > 1,
          submenu: spaces
            .filter((sp) => sp.id !== here)
            .map((sp) => ({
              label: sp.name,
              click: () => moveChatToSpaceAndTell(chatId, sp.id)
            }))
        })
      }
      // Come back to it later: the dot goes back on until it is opened again.
      // Which way it reads is the window's to say — the marks live there.
      template.push({
        label: unread ? 'Mark as read' : 'Mark as unread',
        click: () => win.webContents.send('chat:mark', { chatId, unread: !unread })
      })
      const pinned = Boolean(getChat(chatId)?.pinned)
      template.push({
        label: 'Duplicate chat',
        click: () => void duplicateAndShow(chatId)
      })
      template.push({
        label: pinned ? 'Unpin chat' : 'Pin chat',
        click: () => {
          setChatPinned(chatId, !pinned)
          win.webContents.send('projects:changed', {})
          pushChats()
        }
      })
      const fav = chatIsFavorite(chatId)
      template.push({
        label: fav ? 'Remove from Favorites' : 'Add to Favorites',
        click: () => toggleFavorite(chatId, !fav)
      })
      template.push({ type: 'separator' })
      // A worktree chat's changes can be kept (squashed into the project) or
      // thrown away when you're done.
      if (cwd && inWorktree(cwd)) {
        const projectPath = worktreeProject(cwd)
        template.push(
          {
            label: 'Keep changes…',
            click: () => void askKeep(win, { chatId, workspaceId, projectPath, wtPath: cwd })
          },
          {
            label: 'Throw away…',
            click: () => void askThrowAway(win, { chatId, workspaceId })
          },
          { type: 'separator' }
        )
      }
      template.push(
        {
          label: 'Clear chat…',
          click: async () => {
            const { response } = await dialog.showMessageBox(win, {
              type: 'warning',
              buttons: ['Clear', 'Cancel'],
              defaultId: 1,
              message: 'Clear this chat?',
              detail: 'The transcript and its session context are wiped. The chat itself stays.'
            })
            if (response === 0) {
              forgetChat(chatId)
              win.webContents.send('chat:cleared', { chatId, workspaceId })
            }
          }
        },
        { type: 'separator' },
        // Out of the lists, kept whole: found again under Archived (and by search), and back by
        // itself when a message is sent to it.
        getChat(chatId)?.archivedAt != null
          ? { label: 'Unarchive chat', click: () => archiveChats([chatId], false) }
          : { label: 'Archive chat', click: () => archiveChats([chatId], true) },
        {
          label: 'Delete chat',
          click: () => win.webContents.send('chat:delete', { chatId, workspaceId })
        }
      )
      popupMenu(win, template)
    }
  )

  // Right-click a branch row. These actions have to live here rather than only
  // inside a chat: a worktree whose chat was deleted still exists on disk, and
  // used to be both invisible and unreachable — you could see the work but had
  // no way to land it or bin it.
  ipcMain.on(
    'worktree:menu',
    (e, p: { projectPath: string; wtPath: string; branch: string | null; base: string | null }) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win) return
      const send = (action: 'merge' | 'delete'): void =>
        win.webContents.send('worktree:menu-action', { action, ...p })
      const template: Electron.MenuItemConstructorOptions[] = [
        {
          label: p.base ? `Merge into ${p.base}…` : 'Merge…',
          click: () => send('merge')
        },
        { label: 'Delete branch…', click: () => send('delete') },
        { type: 'separator' },
        { label: 'Reveal in Finder', click: () => shell.showItemInFolder(p.wtPath) },
        { label: 'Copy Path', click: () => clipboard.writeText(p.wtPath) }
      ]
      popupMenu(win, template)
    }
  )

  // "Move to Workspace ▸" for a project (its Conductor goes with it). One path for the
  // project row's menu and the Conductor card / header menus.
  const moveToWorkspaceItem = (wsId: string): Electron.MenuItemConstructorOptions => ({
    label: 'Move to Workspace',
    enabled: listSpaces().length > 1,
    submenu: listSpaces().map((sp) => ({
      label: sp.name,
      type: 'radio' as const,
      checked: sp.id === (spaceOfWorkspace(wsId) ?? activeSpaceId()),
      click: () => {
        assignSpace(wsId, sp.id)
        broadcastToWindows('projects:changed', {})
        broadcastToWindows('spaces:changed', {})
      }
    }))
  })

  // Right-click (or ⋯) a card in the sidebar's Conductor section.
  // Also the Conductor view's header menu (`where` 'view': it is open already).
  ipcMain.on('conductor:card-menu', (e, wsId: unknown, where: unknown, rawAt: unknown) => {
    const a = rawAt as { x?: unknown; y?: unknown } | null | undefined
    const at =
      a && Number.isFinite(a.x) && Number.isFinite(a.y)
        ? { x: Number(a.x), y: Number(a.y) }
        : undefined
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || typeof wsId !== 'string' || !getConductor(getDb(), wsId)) return
    const send = (action: string): void =>
      win.webContents.send('workspace:menu-action', { action, id: wsId, path: '' })
    popupMenu(
      win,
      [
        { label: 'Open Conductor', visible: where !== 'view', click: () => send('open-sessions') },
        { label: 'Conductor Settings…', click: () => send('conductor-settings') },
        { label: 'Name and Icon…', click: () => send('look') },
        {
          label: 'Auto-allow Permission Requests',
          type: 'checkbox',
          checked: autoAllowState(wsId).on,
          click: () => void setAutoAllow(wsId, !autoAllowState(wsId).on)
        },
        moveToWorkspaceItem(wsId),
        { type: 'separator' },
        { label: 'Remove Conductor…', click: () => send('remove-conductor') }
      ],
      at
    )
  })

  // Right-click a project row in the sidebar. Worktree chats are the point —
  // a sibling conversation on a fresh git worktree of the project, so two lines
  // of work don't step on each other's files. Only offered for a real repo.
  ipcMain.on(
    'workspace:menu',
    (
      e,
      ws: {
        id: string
        path: string
        isRepo: boolean
        chatId?: string | null
        at?: { x?: unknown; y?: unknown }
      }
    ) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win) return
      const send = (action: string): void =>
        win.webContents.send('workspace:menu-action', { action, id: ws.id, path: ws.path })
      // One entry: New Chat isolates itself on a repo now (a chat is a checkout),
      // so the separate worktree item is gone.
      const conductor = getConductor(getDb(), ws.id)
      const template: Electron.MenuItemConstructorOptions[] = [
        { label: 'New Chat', click: () => send('new-chat') },
        conductor
          ? {
              label: 'Open Conductor',
              click: () => {
                askToOpen(ws.id, conductor.chatId)
                send('open-sessions')
              }
            }
          : {
              label: 'Start Conductor…',
              // The app's own one-step modal (StartConductorModal), not a system alert.
              click: () => send('start-conductor')
            },
        // The app's own confirm sheet (RemoveConductorSheet) says what stays and what stops.
        { label: 'Remove Conductor…', visible: !!conductor, click: () => send('remove-conductor') },
        { label: 'Rename…', click: () => send('rename') },
        // File the project under another workspace (work, hobby…); it leaves this one's list.
        moveToWorkspaceItem(ws.id),
        // Out of the sidebar and every list, kept whole; found under Archived. Not while it runs.
        { label: 'Archive Project', click: () => void archiveProjectChecked(ws.id) }
      ]
      // This row IS the conversation that works in the folder — it has no row of
      // its own — so the only place to empty it is here.
      if (ws.chatId) {
        const chatId = ws.chatId
        const pinned = Boolean(getChat(chatId)?.pinned)
        const fav = chatIsFavorite(chatId)
        template.push(
          {
            label: pinned ? 'Unpin conversation' : 'Pin conversation',
            click: () => {
              setChatPinned(chatId, !pinned)
              win.webContents.send('projects:changed', {})
              pushChats()
            }
          },
          {
            label: fav ? 'Remove from Favorites' : 'Add to Favorites',
            click: () => toggleFavorite(chatId, !fav)
          },
          {
            label: 'Clear this conversation…',
            click: async () => {
              const { response } = await dialog.showMessageBox(win, {
                type: 'warning',
                buttons: ['Clear', 'Cancel'],
                defaultId: 1,
                message: 'Clear this conversation?',
                detail:
                  'Everything said in it goes, on this Mac and on your phone, and the agent starts fresh. The project and its files are untouched.'
              })
              if (response === 0) {
                forgetChat(chatId)
                win.webContents.send('chat:cleared', { chatId, workspaceId: ws.id })
              }
            }
          }
        )
      }
      template.push(
        { type: 'separator' },
        { label: 'Reveal in Finder', click: () => shell.showItemInFolder(ws.path) },
        { label: 'Copy Path', click: () => clipboard.writeText(ws.path) },
        { type: 'separator' },
        {
          // The sheet (ProjectLookSheet): the name, a picture, an emoji or letters, Reset, Undo.
          label: 'Name and Icon…',
          click: () => send('look')
        },
        { type: 'separator' },
        // The row's hover × was removed (it sat where the repos caret had been);
        // this is the one place a project comes off the list now.
        { label: 'Remove from Superagent', click: () => send('remove') }
      )
      popupMenu(
        win,
        template,
        ws.at && Number.isFinite(ws.at.x) && Number.isFinite(ws.at.y)
          ? { x: Number(ws.at.x), y: Number(ws.at.y) }
          : undefined
      )
    }
  )

  // Right-click a desktop icon (or a multi-selection). The renderer owns the
  // actual actions (it has the desk state), so this native menu just routes the
  // chosen verb back with the paths it applies to.
  ipcMain.on(
    'desk:menu',
    (e, info: { paths: string[]; single: boolean; isLink: boolean; isDir: boolean }) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win) return
      const send = (action: string): void =>
        win.webContents.send('desk:menu-action', { action, paths: info.paths })
      const template: Electron.MenuItemConstructorOptions[] = []
      if (info.single) {
        template.push(
          { label: 'Open', click: () => send('open') },
          { label: 'Rename', click: () => send('rename') }
        )
      }
      // A link just comes off the desk; a real file goes to the Trash.
      const del = info.isLink
        ? 'Remove from Desktop'
        : info.paths.length > 1
          ? `Move ${info.paths.length} Items to Trash`
          : 'Move to Trash'
      template.push(
        { label: 'Reveal in Finder', click: () => send('reveal') },
        { type: 'separator' },
        { label: del, click: () => send('delete') }
      )
      popupMenu(win, template)
    }
  )

  // Right-click on a file-tree row: the little things a real file browser owes you.
  ipcMain.on('files:menu', (e, absPath: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (win)
      popupMenu(win, [
        { label: 'Reveal in Finder', click: () => shell.showItemInFolder(absPath) },
        { label: 'Copy Path', click: () => clipboard.writeText(absPath) },
        { type: 'separator' },
        { label: 'Open with Default App', click: () => void shell.openPath(absPath) }
      ])
  })

  ipcMain.handle('dialog:pickFolder', async () => {
    // Lets the packaged Electron E2E suite exercise the real Add Folder button
    // without trying to automate macOS's out-of-process file picker.
    if (process.env.COVE_E2E_PICK_FOLDER) {
      const path = process.env.COVE_E2E_PICK_FOLDER
      return { path, name: basename(path) }
    }
    const win = BrowserWindow.getFocusedWindow()
    const result = await dialog.showOpenDialog(win!, {
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    const path = result.filePaths[0]
    return { path, name: basename(path) }
  })

  // Every launch writes its own per-workspace MCP config (with ?ws=…), so no
  // global config file is needed.
  // E2E hook, like COVE_E2E_PROJECT: tell the test where the agent's tools
  // live, so it can call them as an agent would without running one.
  void startMcpServer().then(({ url }) => {
    if (process.env.COVE_E2E_MCP_URL_FILE) {
      writeFileSync(process.env.COVE_E2E_MCP_URL_FILE, url)
      // A test stands in for an agent, so it needs what an agent is given: the
      // token for its own conversation. Only ever in a test run.
      ;(globalThis as unknown as { __mcpToken: typeof chatToken }).__mcpToken = chatToken
      // And a way to put words into a conversation's history without an agent.
      ;(globalThis as unknown as { __said: typeof saidInChat }).__said = saidInChat
    }
  })

  // Before any pane exists: the old per-project cookie jars fold into the one
  // shared session, so an update doesn't read as "it logged me out". One-time,
  // and a no-op on every launch after the first.
  // Sweep FIRST: it only acts when the merge finished on a PREVIOUS launch,
  // which is the one time the old jars are guaranteed not to be open. On the
  // migration boot itself the marker is still unset, so this is a no-op and
  // the deletion waits for the next start.
  sweepMergedPartitions()
  await mergeLegacyPartitions()

  createWindow()
  promptLinksReady()

  // Check GitHub Releases for a newer version and update quietly (packaged only).
  startAutoUpdate()

  // Agents that were working when the app quit, restarted for an update or crashed carry on
  // (main/restart-resume.ts): the last run's note is read first, then this run starts its own.
  const lastRun = takeInterrupted()
  setRunningProbe(() =>
    listAllChats()
      .filter((c) => chatIsGenerating(c.id))
      .map((c) => ({
        chatId: c.id,
        ...(hasOpenApprovalFor(c.id) ? { needsPerson: true } : {}),
        ...(stoppedRecently(c.id) ? { stopped: true } : {}),
        ...(promisedOf(c.id).length ? { promised: promisedOf(c.id) } : {})
      }))
  )
  startRunningSnapshot()
  logBus.on('event', (({
    event
  }: {
    event: { chatId: string; data: { kind: string; source?: string; text?: string } }
  }) => {
    const { chatId, data } = event
    if (data.kind === 'user' || data.kind === 'turn_end') noteActivity()
    if (data.kind === 'user') restartTurnStarted(chatId)
    // The person (or Main) wrote: a new request, and a new count of automatic resumes.
    if (
      data.kind === 'user' &&
      data.source !== 'superagent' &&
      !/^\s*\[(?:Superagent|Conductor)\]/.test(data.text ?? '')
    )
      personWrote(chatId)
  }) as (...args: unknown[]) => void)
  setTimeout(() => {
    resumeFromSnapshot(lastRun, {
      now: () => Date.now(),
      facts: (chatId) => {
        const row = restartRowFacts(chatId)
        return {
          exists: !!getChat(chatId),
          closed: row?.closed ?? false,
          generating: chatIsGenerating(chatId),
          handMarked: row?.handMarked ?? false,
          keepOff: row?.keepOff ?? false,
          persist: row?.persist ?? false,
          // An open ask, a NEEDS YOU line, a permission or a relayed question: the person's (person-wait.ts).
          asks: pendingAskOf(chatId) !== undefined || waitsOnPerson(chatId) !== null,
          resumes: resumesOf(chatId)
        }
      },
      isWorker: isConductorWorker,
      send: (chatId, worker, promised) =>
        resumeAfterRestart(chatId, restartMessage(worker, promised) + unreadJob(getDb(), chatId), resumesOf(chatId) + 1),
      loaded: () => macIsLoaded(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      changed: (chatId) => {
        const ws = getChat(chatId)?.workspaceId
        if (ws) broadcastToWindows('conductor:changed', { workspaceId: ws })
      },
      log: (line) => agentLog('restart-resume', '', line)
    })
      // The loops that were running come back too; a chat just told to carry on does not get a
      // round on top of that.
      .then((resumed) => {
        // Agents with "keep going until done" that were idle (not mid-turn) when the app quit
        // carry on too, one after another, once the interrupted ones have been sent on.
        sweepKeepUntilDone()
        return restoreLoopsAfterUpdate(resumed)
      })
      .catch(() => undefined)
  }, 8000)

  app.on('did-become-active', () => {
    if (process.env.COVE_E2E_QUIET === '1' || process.env.COVE_NO_FOCUS) return
    if (isFocusGuardActive()) return
    const w = appWindow
    if (!w || w.isDestroyed()) return
    const focused = BrowserWindow.getFocusedWindow()
    if (focused && focused !== w) return
    paneLog(
      'app-did-become-active',
      'window',
      JSON.stringify({
        visible: w.isVisible(),
        minimized: w.isMinimized(),
        focused: w.isFocused(),
        hidden: app.isHidden?.() ?? false
      })
    )
    if (w.isMinimized() || !w.isVisible() || app.isHidden?.()) bringAppForward()
    else w.moveTop()
  })

  app.on('activate', function () {
    paneLog('app-activate', 'window')
    // A Dock click is the user asking for this app BY NAME: not a focus to bounce back (the
    // focus guard cannot see intent). This listener used to be added again by every
    // createWindow() as well, and never removed.
    allowUserFocus()
    // The dot is a window too, and is not the app's window: with only it left,
    // a Dock click still has to bring the app back.
    if (!appWindow || appWindow.isDestroyed()) createWindow()
    // And with the app's window there but minimised, hidden or behind: macOS
    // brings an app's window back on a Dock click only when it has none
    // showing, and the dot is one showing. So the click did nothing at all
    // ("I cannot open the app from the Dock, the dot prevents it"). Asked for
    // by name, the window comes forward whatever the dot is doing.
    else if (process.env.COVE_E2E_QUIET !== '1') {
      // Pull onto the current Space if the user clicked the Dock twice in a row
      // (even when the first click gave the window focus on another Space), or
      // when the window is already focused on a Dock click (they are clicking
      // the Dock because they still cannot see it).
      const now = Date.now()
      const w = appWindow
      const again = now - lastDockClickAt < 4000 || w.isFocused()
      lastDockClickAt = now
      // What the window was like when the click arrived, to explain the next "it did not come".
      paneLog(
        'dock-click',
        'window',
        JSON.stringify({
          again,
          visible: w.isVisible(),
          minimized: w.isMinimized(),
          focused: w.isFocused(),
          fullscreen: w.isFullScreen(),
          hidden: app.isHidden?.() ?? false,
          bounds: w.getBounds(),
          displays: screen.getAllDisplays().map((d) => d.bounds),
          focusedWindow: BrowserWindow.getFocusedWindow()?.id ?? null,
          windows: BrowserWindow.getAllWindows().length
        })
      )
      bringAppForward(again)
    }
  })
})

/**
 * An uncaught exception in main must not be a modal crash dialog.
 *
 * Electron's default shows "A JavaScript error occurred in the main process"
 * and leaves the app wounded behind it — the user saw exactly that, from a
 * destroyed pane view being re-attached on a timer. The specific cause is
 * guarded now, but the class remains: log it where the pane debugger already
 * writes, and keep running. Anything that recurs will be in the log with a
 * stack, which is more than the dialog ever gave anyone.
 */
/**
 * What this app weighs on disk, by category — measured, not estimated.
 *
 * The categories follow where the bytes actually are on a real profile
 * (measured 3 Sep 2026): browsing data dwarfed everything at 5.3 GB — sites the
 * agent visited storing caches and service workers, exactly as a Chrome profile
 * grows — then staged update downloads at 431 MB, the app's own caches, and
 * only then the conversations database. Inside that database the bulk is
 * pasted screenshots stored inline (83 MB of images against 3 MB of text), so
 * "conversations" being small-ish is not a display error.
 *
 * `du` does the walking: it is C, it is right about sparse files and hard
 * links, and a JS re-implementation would be slower and wronger.
 */
/**
 * Clear the rebuildable parts of browsing data, keep the logins.
 *
 * Of a real 5.3 GB of browsing data, cookies — the only part whose loss a user
 * feels — were about a megabyte. The rest was HTTP cache, service workers and
 * compiled-JS cache, which sites rebuild on the next visit. So this clears
 * exactly those three, in the shared browser session AND the default session
 * (panes lived there before partitions existed, and it still holds half a
 * gigabyte of their service workers), and never touches cookies, local
 * storage or IndexedDB.
 */
ipcMain.handle('app:clear-browser-caches', async () => {
  const sessions = [session.defaultSession, session.fromPartition(SHARED_BROWSER_PARTITION)]
  for (const s of sessions) {
    await s.clearCache()
    await s.clearCodeCaches({})
    await s.clearStorageData({ storages: ['cachestorage', 'serviceworkers', 'shadercache'] })
  }
  return true
})

/**
 * What the app writes for its own fault-finding: a few small logs, and
 * `diagnostics`, where a memory snapshot of several gigabytes can land. None
 * of it is the user's and none of it is needed to run.
 */
const LOG_PATHS = [
  'updater.log',
  'pane-debug.log',
  'pane-debug.log.old',
  'memory.log',
  'memory.log.old',
  'diagnostics'
]

ipcMain.handle('app:clear-logs', () => {
  const userData = app.getPath('userData')
  for (const p of LOG_PATHS) rmSync(join(userData, p), { recursive: true, force: true })
})

ipcMain.handle('app:storage-usage', async () => {
  const userData = app.getPath('userData')
  const updCache = join(app.getPath('home'), 'Library', 'Caches', 'superagent-updater')
  const groups: { key: string; label: string; paths: string[] }[] = [
    {
      key: 'browsing',
      label: 'Browsing data — sites the agent visited (caches, logins, service workers)',
      paths: ['Partitions', 'Service Worker', 'IndexedDB', 'Cookies', 'Cookies-journal'].map((p) =>
        join(userData, p)
      )
    },
    {
      key: 'conversations',
      label: 'Conversations — transcripts, mostly pasted images',
      paths: [
        'cove.db',
        'cove.db-wal',
        'cove.db-shm',
        'transcripts.sqlite',
        'transcripts.sqlite-wal',
        'transcripts.sqlite-shm',
        'attachments'
      ].map((p) => join(userData, p))
    },
    {
      key: 'caches',
      label: "The app's own caches — safe for macOS to reclaim",
      paths: ['Cache', 'Code Cache', 'GPUCache', 'DawnWebGPUCache', 'DawnGraphiteCache'].map((p) =>
        join(userData, p)
      )
    },
    { key: 'updates', label: 'Update downloads — installers already applied', paths: [updCache] },
    {
      key: 'logs',
      label: 'Logs — what the app noted for finding a fault; nothing of yours',
      paths: LOG_PATHS.map((p) => join(userData, p))
    }
  ]
  const duK = (path: string): Promise<number> =>
    new Promise((resolve) => {
      execFile('du', ['-sk', path], (err, out) => {
        resolve(err ? 0 : Number(out.split('\t')[0] || 0) * 1024)
      })
    })
  return Promise.all(
    groups.map(async (g) => ({
      key: g.key,
      label: g.label,
      bytes: (await Promise.all(g.paths.map(duK))).reduce((a, b) => a + b, 0)
    }))
  )
})

// The Conversations category, broken down by project — the unit someone
// actually thinks in when deciding what to clear. Cheap (grouped SQL, no
// disk walk), so unlike storage-usage above it can run whenever asked.
ipcMain.handle('app:storage-by-project', () => storageByProject())

// Compacting the stores (storage-compact.ts): how much it would give back, what the last one did,
// and asking for one, which restarts the app.
ipcMain.handle('storage:space', () => storeSpace(app.getPath('userData')))
ipcMain.handle('storage:compact-result', () => takeCompactResult(app.getPath('userData')))
ipcMain.handle('storage:compact', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  const opts = {
    type: 'question' as const,
    buttons: ['Compact and restart', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: 'Compact your conversations?',
    detail:
      'Superagent restarts and gives back the free space inside its conversation stores. It takes about a minute. Nothing is deleted, and chats that are working carry on after the restart.'
  }
  const { response } = win
    ? await dialog.showMessageBox(win, opts)
    : await dialog.showMessageBox(opts)
  if (response !== 0) return false
  // The same care as a restart for an update: working chats and loops come back afterwards.
  try {
    recordInterrupted()
    saveLoopsForUpdate()
  } catch {
    // they just won't resume
  }
  try {
    await flushAllTranscripts(8000)
  } catch {
    // best effort
  }
  requestCompact(app.getPath('userData'))
  allowQuit()
  app.relaunch()
  app.quit()
  return true
})

ipcMain.handle('app:clear-workspace-chats', (_e, workspaceId: string) => {
  const chatIds = clearWorkspaceChats(workspaceId)
  for (const chatId of chatIds) broadcastToWindows('chat:cleared', { chatId, workspaceId })
})

// A project's own icon: a manual override if one was ever set, otherwise
// whatever's actually IN the folder — a website's favicon, a native app's own
// app icon. Finding it walks the folder synchronously, so the answer is kept:
// the ⌘K palette asks for every row it shows, and asking hundreds of times
// blocked the main process (and so every window) for seconds. `force` reads
// again (the agent just worked in the project); a new or cleared override is
// seen at once, since it is checked before the cache.
const detectedIcons = new Map<string, DetectedIcon | null>()
// Finding a project's icon walks its folders and decodes images on the main thread, 60 to 330 ms
// per project: with thirty-odd projects that was seconds of a frozen window at start-up. Now the
// answers are kept between launches (a week), and the ones still to find go one at a time with a
// breath between, so a click or a keystroke is never stuck behind them.
const ICON_KEEP_MS = 7 * 24 * 3600 * 1000
/**
 * `force` (an agent finished in the project) reads again at most this often per project. Every
 * agent's turn end asked, from every row showing the project's icon, and each answer walked the
 * folder five levels deep and decoded its images on the main thread: with ~15 Conductor agents it was
 * a third of everything main did (measured in the app's own hot-main profiles, beta.79).
 */
export const ICON_FORCE_GAP_MS = 10 * 60_000
const iconForcedAt = new Map<string, number>()
let iconQueue: Promise<unknown> = Promise.resolve()
const breath = (): Promise<void> => new Promise((r) => setTimeout(r, 15))
async function resolveProjectIcon(
  workspaceId: string,
  path: string,
  force?: boolean
): Promise<DetectedIcon | { source: 'custom'; dataUri: string } | null> {
  {
    const override = kvGet(iconKvKey(workspaceId))
    if (override) return { source: 'custom', dataUri: override }
    if (force) {
      const last = iconForcedAt.get(path) ?? 0
      if (Date.now() - last < ICON_FORCE_GAP_MS && detectedIcons.has(path)) force = false
      else iconForcedAt.set(path, Date.now())
    }
    if (!force && detectedIcons.has(path)) return detectedIcons.get(path) ?? null
    const key = `iconDetected:${path}`
    if (!force) {
      try {
        const raw = kvGet(key)
        const kept = raw ? (JSON.parse(raw) as { at: number; icon: DetectedIcon | null }) : null
        if (kept && Date.now() - kept.at < ICON_KEEP_MS) {
          detectedIcons.set(path, kept.icon)
          return kept.icon
        }
      } catch {
        // a damaged entry is found again
      }
    }
    const run = iconQueue.then(async () => {
      if (!force && detectedIcons.has(path)) return detectedIcons.get(path) ?? null
      await breath()
      const found = detectProjectIcon(path)
      detectedIcons.set(path, found)
      try {
        kvSet(key, JSON.stringify({ at: Date.now(), icon: found }))
      } catch {
        // not kept; found again next time
      }
      return found
    })
    iconQueue = run.catch(() => undefined)
    return run
  }
}
ipcMain.handle(
  'project:icon',
  (_e, workspaceId: string, path: string, force?: boolean) =>
    resolveProjectIcon(workspaceId, path, force)
)

/** The picture each workspace (Space) wears in the picker, from its projects' own pictures
 *  (shared/space-icon.ts). Answers one at a time through the same queue as the sidebar rows. */
ipcMain.handle('spaces:icons', async () => {
  const out: Record<string, SpaceIcon> = {}
  const tree = getFullTree()
  const spaces = listSpaces()
  const letters = distinctLetters(spaces)
  for (const sp of spaces) {
    const pictures: (string | null)[] = []
    for (const g of tree)
      for (const w of g.workspaces) {
        if ((w.spaceId ?? DEFAULT_SPACE_ID) !== sp.id) continue
        const ic = w.kind === 'app' ? await resolveProjectIcon(w.id, w.path) : null
        pictures.push(ic && ic.source !== 'kind' ? ic.dataUri : null)
      }
    out[sp.id] = pickSpaceIcon(sp, pictures, null, letters.get(sp.id))
  }
  return out
})

registerProjectLookIpc()

/**
 * The Conductor's offer of an icon for a project that only has the generic folder (shared/
 * project-icon-suggest.ts). `project:icon-offer` answers what the three are made from, or null when
 * there is nothing to offer: the person set an icon, the project has a real one, it was offered
 * before (picked or skipped), or it has no Conductor. Never overwrites an icon the person set.
 */
const iconOfferKey = (id: string): string => `iconOffer:${id}`
const readHead = (path: string, max: number): string => {
  try {
    return readFileSync(path, 'utf8').slice(0, max)
  } catch {
    return ''
  }
}
ipcMain.handle('project:icon-offer', (_e, workspaceId: string) => {
  if (typeof workspaceId !== 'string') return null
  const db = getDb()
  if (!getConductor(db, workspaceId)) return null
  if (kvGet(iconOfferKey(workspaceId)) || kvGet(iconKvKey(workspaceId))) return null
  const ws = db.prepare('SELECT name, path FROM workspaces WHERE id = ?').get(workspaceId) as
    { name: string; path: string } | undefined
  if (!ws) return null
  const found = detectProjectIcon(ws.path)
  if (!isGenericIcon(found)) return null
  const titles = (
    db
      .prepare(
        'SELECT title FROM chats WHERE workspaceId = ? AND title IS NOT NULL AND incognito = 0 ORDER BY updatedAt DESC LIMIT 30'
      )
      .all(workspaceId) as { title: string }[]
  ).map((r) => r.title)
  const docs = [
    readHead(join(ws.path, 'README.md'), 2500),
    readHead(join(ws.path, 'CLAUDE.md'), 2500)
  ].join('\n')
  return { name: ws.name, docs, titles, path: ws.path }
})

ipcMain.handle('project:icon-offer-pick', (_e, workspaceId: string, dataUri: unknown) => {
  if (typeof workspaceId !== 'string' || !okIconPng(dataUri)) return false
  // An icon the person set (or an earlier pick) is never replaced.
  if (kvGet(iconKvKey(workspaceId))) return false
  if (!setProjectLook(workspaceId, { icon: dataUri }).ok) return false
  kvSet(iconOfferKey(workspaceId), 'picked')
  return true
})

ipcMain.handle('project:icon-offer-skip', (_e, workspaceId: string) => {
  if (typeof workspaceId === 'string') kvSet(iconOfferKey(workspaceId), 'skipped')
})

process.on('uncaughtException', (err) => {
  paneLog('uncaught-exception', 'main', `${err.message}\n${err.stack ?? ''}`)
  healthLog(`uncaught exception in main: ${err.message}`)
})
process.on('unhandledRejection', (reason) => {
  healthLog(
    `unhandled rejection in main: ${String((reason as Error)?.message ?? reason).slice(0, 300)}`
  )
})
// A renderer or helper process that dies leaves no trace in the app's own logs,
// and a window that went white looked like "it crashed". Written down now, for
// Settings → Copy diagnostics.
app.on('child-process-gone', (_e, d) => {
  healthLog(
    `CRASH child process gone: type=${d.type} reason=${d.reason} exit=${d.exitCode} name=${d.name ?? ''}`
  )
})
ipcMain.handle('app:diagnostics', () => buildDiagnostics())

// will-quit, not before-quit: before-quit runs even when the quit is then
// called off (the save guard in transcripts.ts keeps the app open when a window
// has not saved), and this used to run anyway — the app stayed open with the
// phone's relay link closed, agents killed and routines stopped, and the phone
// said "Mac asleep" until the next restart (2026-10-20 and 21). will-quit fires
// only once every before-quit handler has let the quit go ahead.
app.on('will-quit', () => {
  // Write down the chats still working, before they are killed: the next start sends them on.
  try {
    recordInterrupted()
  } catch {
    // they just won't resume
  }
  // The Conductor's cleanup: no git, lsof or size left running behind the app.
  stopConductorCleanup()
  // Sleep is the Mac's again once Superagent is gone (lid-awake.ts).
  releaseLidAwake()
  stopCompanion()
  killAllAgents()
  killAllOneShots()
  closeExternalBrowsers()
  stopRoutines()
  stopAllSimStreams()
  stopAllSimInput()
  // Quit means quit: the conversations' simulators go too (not the person's own).
  shutDownSimulatorsOnQuit()
  // Incognito chats end with the app.
  try {
    purgeIncognitoChats(sessionHomes(app.getPath('userData')))
  } catch {
    // the next start sweeps them
  }
})

/** The app's own windows are all closed (the dot does not count as one). */
function onAppWindowsClosed(): void {
  // A pending update installs on quit — and with no windows open there is
  // nothing to lose, so take the moment. Otherwise closing the last window
  // leaves the OLD version running headless (macOS convention), and reopening
  // from the Dock resurrects the same stale process with the same "restart to
  // update" pill: the infinite-update-loop report. With the dot on, a restart
  // rather than a quit, so the dot is back (shared/last-window.ts).
  switch (afterLastWindow(process.platform, isUpdateDownloaded(), dotEnabled())) {
    case 'quit':
      app.quit()
      break
    case 'restart':
      installUpdateNow()
      break
    case 'stay':
      break
  }
}
app.on('window-all-closed', onAppWindowsClosed)
// With the dot floating, Electron never sees "all closed" when the main window
// goes: the same moment is when the last window that is not the dot closes.
app.on('browser-window-created', (_e, created) => {
  created.on('closed', () => {
    const left = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
    if (left.length > 0 && left.every((w) => isDotWindow(w))) onAppWindowsClosed()
  })
})
