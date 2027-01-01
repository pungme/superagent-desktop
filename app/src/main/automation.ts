import { authAsking, authAware, authHeld, authMessage, publicAddress } from './http-auth-guard'
import { pageClosedBy } from './browser-http-auth'
import { loadAddress } from './typed-login'
import { bareAddress, bareText, loggedAddress, withoutOwnLogin } from '../shared/bare-address'
import { onPaneInput, playingInput, type InputKind } from './keyboard-owner'
import { sealedPanes } from './sign-in-seal'
import { basePaneOf, HELD_MESSAGE, holdHooks, isHeld } from './login-hold'
import { agentActs, agentWorksOn } from './agent-page'
import { detachPending, detachWhenCaptured, trackCapture } from './capture-guard'
import {
  HANDS_OFF_MESSAGE,
  SIGN_IN_REFUSED_MESSAGE,
  isHandsOff,
  isSignInRefused
} from './google-signin'
import {
  BrowserWindow,
  WebContents,
  WebFrameMain,
  app,
  ipcMain,
  webContents as allWebContents
} from 'electron'
import { statSync } from 'fs'
import { isAbsolute } from 'path'
import { ARMED_MS, ChooserWatch, PERSON_MS, foreignHost, type PendingChooser } from './file-chooser'
import {
  frameHost,
  pageName,
  realFile,
  siteOf,
  type UploadApproval,
  type UploadSeen
} from './upload-approval'
import {
  UPLOAD_TARGET_JS,
  aimJs,
  dropTakenJs,
  droppedJs,
  dropWatchJs,
  fileInputJs,
  frameCornerJs,
  locateJs,
  markFilesJs,
  newFileJs,
  pickersJs,
  readFrameJs,
  scrollJs,
  selectJs
} from './page-scripts'
import {
  ensureBackgroundPane,
  ensureCompositing,
  releaseCompositing,
  getPaneWebContents,
  pageFor,
  paneForOffer,
  paneLog,
  withoutStealingFocus,
  markAgentLoad,
  holdCompositing
} from './browser'
import { broadcastToWindows, pushBounded, normalizeUrl } from './util'
import { peekClip, type PeekViewport } from '../shared/mini-browser'
import {
  externalBrowserForPane,
  externalPage,
  existingExternalPage,
  ExternalPage,
  profileDir
} from './external-browser'

/**
 * Browser automation primitives operating on a workspace's browser pane.
 * Used by the MCP server; every action is visible in the pane (principle #5).
 *
 * Page reading uses the indexed-interactive-element model: read_page returns
 * numbered visible elements, click targets an index or visible text. Text
 * targeting survives DOM shifts (modals) better than indices.
 *
 * The scripts that run in the page are in page-scripts.ts. What is here is the
 * part only main can do: putting the frames of a page together, sending input,
 * and answering the dialogs a page puts up.
 */

interface ConsoleEntry {
  level: string
  message: string
  ts: number
}

interface NetEntry {
  url: string
  status?: number
  failed?: string
  ts: number
}

const consoleBuffers = new Map<string, ConsoleEntry[]>()
const netBuffers = new Map<string, NetEntry[]>()
const attached = new Set<string>()
const stopped = new Set<string>()

/** Notify the renderer that Claude is acting on this pane (drives the "Claude is browsing" indicator). */
export function signalActivity(paneId: string): void {
  broadcastToWindows('browser:activity', paneId)
}

/** User pressed Stop: detach the debugger and reject the next tool call for a short cooldown. */
export function stopAutomation(paneId: string): void {
  stopped.add(paneId)
  const cooled = new Promise((r) => setTimeout(r, 2000))
  const contents = getPaneWebContents(paneId)
  let detached: Promise<unknown> = Promise.resolve()
  if (contents && attached.has(paneId)) {
    attached.delete(paneId)
    // After a mini-browser picture under way, never in the middle of one (capture-guard.ts).
    detached = detachWhenCaptured(contents.id, contents.debugger).then((clean) => {
      if (!clean) paneLog('detach-cut-capture', paneId, 'stop')
    })
  }
  // The next tool call re-attaches, so it waits for the detach too.
  void Promise.all([cooled, detached]).then(() => stopped.delete(paneId))
}

function assertNotStopped(paneId: string): void {
  if (stopped.has(paneId)) throw new Error('Browsing was stopped by the user.')
}

/**
 * Pages Superagent is signing in on (logins.ts). From the moment a sign-in starts
 * until its fields are sent and emptied, nothing an agent asks of the page runs:
 * no read, script, screenshot, click, key, console or network list, in that
 * chat's pane or any of its tabs (`<base>::t…`). A call already under way is cut
 * off at its next step (the driver checks on every use). What the page printed
 * to its console or loaded meanwhile is dropped when the seal lifts.
 */
export const SEALED_MESSAGE =
  'Superagent is signing in on this page right now. Wait for sign_in to finish, then carry on.'

export function isSealed(paneId: string): boolean {
  return authHeld(paneId) || signingIn(paneId)
}
function signingIn(paneId: string): boolean {
  for (const base of sealedPanes.keys())
    if (paneId === base || paneId.startsWith(`${base}::`)) return true
  return false
}

/** Seals on one chat can overlap (sign_in, a page loaded fresh for the person): the last one lifts it. */
const sealDepth = new Map<string, number>()
export function sealPane(base: string): void {
  sealDepth.set(base, (sealDepth.get(base) ?? 0) + 1)
  if (!sealedPanes.has(base)) sealedPanes.set(base, Date.now())
}

export function unsealPane(base: string): void {
  const left = (sealDepth.get(base) ?? 1) - 1
  if (left > 0) return void sealDepth.set(base, left)
  sealDepth.delete(base)
  const since = sealedPanes.get(base)
  sealedPanes.delete(base)
  if (since !== undefined) dropRecordedSince(base, since)
}

/** What the page printed or loaded since then is forgotten (it could carry the password). */
export function dropRecordedSince(base: string, since: number): void {
  for (const buffers of [consoleBuffers, netBuffers] as Map<string, { ts: number }[]>[])
    for (const [id, buf] of buffers)
      if (id === base || id.startsWith(`${base}::`))
        buffers.set(
          id,
          buf.filter((e) => e.ts < since)
        )
}

function assertNotSealed(paneId: string, opts: Quiet): void {
  // The one step left to an agent there is to go elsewhere, once nobody is typing a password.
  if (authHeld(paneId) && !(opts.leaves && !authAsking(paneId)))
    throw new Error(authMessage(paneId))
  if (opts.internal || opts.quiet) return
  if (signingIn(paneId)) throw new Error(SEALED_MESSAGE)
  // The person just filled a saved login here (login-hand.ts).
  if (isHeld(paneId)) throw new Error(HELD_MESSAGE)
}

export function registerAutomationIpc(): void {
  ipcMain.on('browser:stop-automation', (_e, paneId: string) => stopAutomation(paneId))
  ipcMain.handle('browser:peek', (e, paneId: string, width: number) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    // A picture only while the person is in the window: capturing parks a hidden page in the
    // window's view tree, and an attached view can ask macOS to bring the app forward. Out of
    // the window the mini keeps its last picture and the address and title still update.
    // A quiet test run keeps its window hidden: COVE_E2E_PEEK (unpackaged only) takes pictures anyway.
    const testPeek = process.env.COVE_E2E_PEEK === '1' && !app.isPackaged
    const picture =
      width > 0 && !!win && !win.isDestroyed() && (testPeek || (win.isVisible() && win.isFocused()))
    return peek(paneId, width, picture)
  })
}

/** What the mini browser of an agent's pane shows: where the page is, and a small picture of it. */
export interface PagePeek {
  url: string
  title: string
  /** A small JPEG of the visible part of the page; absent when none could be taken now. */
  jpeg?: Buffer
  /** The person's own browser app the page is in ('brave', 'chrome'…), absent for the built-in one. */
  external?: string
}

/** How long a captured hidden page stays parked in the view tree after the last picture. */
const PEEK_HOLD_MS = 4000
/** Longest a picture may take before the mini keeps its last one. */
const PEEK_TIMEOUT_MS = 2500

/**
 * The agent's page in a few kilobytes: its address, title and a JPEG of what is on screen,
 * drawn by the page's own renderer at the thumbnail's size (CDP clip scale), so the main
 * process never decodes or scales a full-size frame. Never creates a pane or a tab: an agent
 * that has none yet has nothing to show. Never announces activity (`quiet`).
 */
export async function peek(
  paneId: string,
  width: number,
  picture = true
): Promise<PagePeek | null> {
  const w = Math.max(80, Math.min(1200, Math.round(width) || 480))
  const external = externalBrowserForPane(paneId)
  if (external) {
    const page = existingExternalPage(paneId)
    if (!page) return null
    try {
      const [url, title] = (await withTimeout(
        page.executeJavaScript('[location.href, document.title]'),
        PEEK_TIMEOUT_MS,
        'peek'
      )) as [string, string]
      const jpeg = picture ? await snap(page, w).catch(() => undefined) : undefined
      return { url: bareAddress(String(url ?? '')), title: bareText(String(title ?? '')), jpeg, external }
    } catch {
      return null
    }
  }
  const contents = getPaneWebContents(paneId)
  if (!contents) return null
  const at = publicAddress(paneId, contents.getURL(), pageClosedBy(contents))
  const out: PagePeek = {
    url: at,
    title: at === bareAddress(contents.getURL()) ? bareText(contents.getTitle()) : siteOf(at).site
  }
  // Mid sign-in the page is the person's: no debugger, no picture.
  if (!picture || isHandsOff(paneId) || stopped.has(paneId) || detachPending(contents.id))
    return out
  try {
    // A page nothing shows paints no frames: park it under the app's view for a moment
    // (no-op for a page on screen). The hold is extended by every picture and lets go
    // PEEK_HOLD_MS after the last one.
    holdCompositing(paneId, PEEK_HOLD_MS)
    const dbg = ensureDebugger(paneId, { quiet: true }).debugger
    // Known to any detach meanwhile (capture-guard.ts): a detach mid-capture leaves the live
    // page a thumbnail in its pane's corner.
    out.jpeg = await trackCapture(contents.id, () =>
      snap({ sendCommand: (m, p) => dbg.sendCommand(m, p) as Promise<never> }, w)
    )
  } catch {
    // No picture this time; the address and title still go.
  }
  return out
}

export async function snap(
  page: { sendCommand<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> },
  width: number
): Promise<Buffer | undefined> {
  const m = await withTimeout(
    page.sendCommand<{
      cssVisualViewport?: PeekViewport
      visualViewport?: { clientWidth: number }
    }>('Page.getLayoutMetrics'),
    PEEK_TIMEOUT_MS,
    'peek'
  )
  const clip = peekClip(m.cssVisualViewport, m.visualViewport?.clientWidth, width)
  if (!clip) return undefined
  const { data } = await withTimeout(
    page.sendCommand<{ data: string }>('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 70,
      optimizeForSpeed: true,
      clip
    }),
    PEEK_TIMEOUT_MS,
    'peek'
  )
  return data ? Buffer.from(data, 'base64') : undefined
}

/**
 * `quiet`: the phone is watching (mirroring the page, or opening one for you),
 * not the agent acting. Don't announce "the agent is browsing": that signal
 * opens the pane in the Mac's window, and the phone asks for a frame about once
 * a second, so the browser kept popping up on the desktop while you watched it
 * on your phone.
 */
interface Quiet {
  quiet?: boolean
  /** Superagent's own sign-in (logins.ts): the one thing that may act on a sealed page. */
  internal?: boolean
  /** It loads another address and reads nothing (a page closed by http-auth-guard.ts). */
  leaves?: boolean
  /** It only waits for something: nothing it does can take the page elsewhere. */
  looks?: boolean
}

function wc(paneId: string, opts: Quiet = {}): WebContents {
  assertNotStopped(paneId)
  assertNotSealed(paneId, opts)
  // The user is signing in to Google here: the agent waits (the phone's
  // mirror may still look).
  if (!opts.quiet && isHandsOff(paneId))
    throw new Error(isSignInRefused(paneId) ? SIGN_IN_REFUSED_MESSAGE : HANDS_OFF_MESSAGE)
  let contents = getPaneWebContents(paneId)
  // A chat driven from the phone, or one the Mac isn't showing, has no pane
  // yet: the window's chat view is what normally makes one. Give it the same
  // live-but-hidden pane the window adopts when the chat opens, instead of
  // telling the agent the browser is closed.
  if (!contents) {
    const win = BrowserWindow.getAllWindows()[0]
    if (win && !win.isDestroyed()) {
      ensureBackgroundPane(win, paneId)
      contents = getPaneWebContents(paneId)
    }
  }
  if (!contents) throw new Error(`No browser pane "${paneId}" — is the browser open?`)
  if (!opts.quiet) signalActivity(paneId)
  keepPainting(paneId)
  return contents
}

/** How long a pane the window is not showing stays parked after the last tool call. */
export const PARK_IDLE_MS = 20_000
const parkTimers = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * Every tool call, not only screenshots: a pane outside the window's view tree
 * reports a hidden 0x0 page (document.hidden, innerWidth 0), so reads, clicks
 * and scrolls saw a page that "could not render". Park it under the app view
 * so it has a real size and visible state, and put it back once the agent has
 * been idle a while. A pane the person has open is untouched (a no-op).
 */
function keepPainting(paneId: string): void {
  if (externalBrowserForPane(paneId)) return
  ensureCompositing(paneId)
  const old = parkTimers.get(paneId)
  if (old) clearTimeout(old)
  parkTimers.set(
    paneId,
    setTimeout(() => {
      parkTimers.delete(paneId)
      releaseCompositing(paneId)
    }, PARK_IDLE_MS)
  )
}

/**
 * What every tool needs from a page, whichever browser it's in: the built-in
 * pane (an Electron WebContents plus its debugger) or a tab in the user's real
 * browser (an ExternalPage over CDP). The tools below are written against this
 * and nothing else, so they work the same in both.
 */
interface PageDriver {
  loadURL(url: string): Promise<void>
  getURL(): Promise<string>
  executeJavaScript(expression: string): Promise<unknown>
  sendCommand<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>
}

/** Console and network events, into the pane's buffers — same shape from either browser. */
function recordCdpEvent(paneId: string, method: string, params: Record<string, unknown>): void {
  if (isSealed(paneId)) return
  if (method === 'Runtime.consoleAPICalled') {
    const args = (params.args ?? []) as { value?: unknown; description?: string }[]
    const message = args
      .map((a) => (a.value !== undefined ? String(a.value) : (a.description ?? '')))
      .join(' ')
    pushBounded(consoleBuffers, paneId, {
      level: String(params.type),
      message: withoutOwnLogin(message, fullAddress(paneId)).slice(0, 500),
      ts: Date.now()
    })
  } else if (method === 'Network.responseReceived') {
    const response = params.response as { url?: string; status?: number } | undefined
    pushBounded(netBuffers, paneId, {
      url: bareAddress(response?.url ?? '(unknown)'),
      status: response?.status,
      ts: Date.now()
    })
  } else if (method === 'Network.loadingFailed') {
    const request = params.request as { url?: string } | undefined
    pushBounded(netBuffers, paneId, {
      url: bareAddress(request?.url ?? '(unknown)'),
      failed: String(params.errorText ?? ''),
      ts: Date.now()
    })
  }
}

/**
 * JavaScript dialogs: alert, confirm, prompt, and the "leave this page?" one.
 *
 * A dialog stops the page, and the agent with it: in the built-in pane it was a
 * native box only a person could answer, in the user's own browser a modal the
 * tools could not see. So while the agent is the one acting, the dialog is
 * answered here and the agent is told what it said and how it was answered.
 *
 * Unasked, an alert is acknowledged and leaving a page is allowed, but a
 * question (confirm, prompt) is answered Cancel: "Delete everything?" is not
 * something to say yes to on the agent's behalf by default. browser_dialog
 * says how the next one should be answered instead.
 */
type DialogType = 'alert' | 'confirm' | 'prompt' | 'beforeunload'
const dialogPlans = new Map<string, { accept: boolean; text?: string }>()
const dialogNotes = new Map<string, string[]>()
const lastToolAt = new Map<string, number>()
/** How long after a tool call a dialog is taken to be the agent's doing. */
const AGENT_WINDOW_MS = Number(
  (process.env.COVE_USER_DATA && !app.isPackaged && process.env.COVE_E2E_AGENT_MS) || 30_000
)

export function agentActing(paneId: string): boolean {
  return Date.now() - (lastToolAt.get(paneId) ?? 0) < AGENT_WINDOW_MS
}

/** An agent is acting in this chat's browser, in this pane or another of its tabs. */
export function agentActingNear(paneId: string): boolean {
  const base = basePaneOf(paneId)
  for (const id of lastToolAt.keys()) if (basePaneOf(id) === base && agentActing(id)) return true
  return false
}

/** When an agent's tool last used this pane; 0 for never. */
export function lastToolOf(paneId: string): number {
  return lastToolAt.get(paneId) ?? 0
}

let toolListener: (paneId: string) => void = () => {}
/** Told before an agent's tool runs on a page (the offer of saved logins goes away at once). */
export function onAgentTool(fn: (paneId: string) => void): void {
  toolListener = fn
}

/**
 * prompt() in the built-in pane never reaches main: Electron answers it null
 * before anyone is asked. So the page's own prompt is replaced with one that
 * reads the plan left for it (browser_dialog) and writes down what happened,
 * for the next tool result to report.
 */
const PROMPT_SHIM_JS = `(() => {
  if (window.__coveDialogs) return;
  window.__coveDialogs = [];
  window.prompt = function (message, fallback) {
    const plan = window.__covePrompt;
    window.__covePrompt = null;
    const accept = !!(plan && plan.accept);
    const text = accept ? String(plan.text !== undefined && plan.text !== null ? plan.text : fallback === undefined ? '' : fallback) : '';
    window.__coveDialogs.push({ message: String(message === undefined ? '' : message), accept, text, planned: !!plan });
    return accept ? text : null;
  };
})()`

/** Say how the next dialog on this pane is to be answered. One dialog's worth. */
export async function planDialog(paneId: string, accept: boolean, text?: string): Promise<string> {
  dialogPlans.set(paneId, { accept, text })
  if (!externalBrowserForPane(paneId)) {
    await getPaneWebContents(paneId)
      ?.executeJavaScript(
        `${PROMPT_SHIM_JS}; window.__covePrompt = ${JSON.stringify({ accept, text: text ?? null })}; true`
      )
      .catch(() => {})
  }
  return `The next dialog will be answered ${accept ? 'OK' : 'Cancel'}${
    text !== undefined ? ` with "${text}"` : ''
  }. Now do the thing that brings it up.`
}

/** Write down what a dialog said and how it was answered, for the agent. */
function noteDialog(
  paneId: string,
  type: DialogType,
  message: string,
  accept: boolean,
  text: string,
  planned: boolean
): void {
  const what =
    type === 'alert'
      ? 'an alert'
      : type === 'beforeunload'
        ? 'a "leave this page?" dialog'
        : `a ${type} dialog`
  const how =
    type === 'alert'
      ? 'acknowledged'
      : accept
        ? type === 'prompt'
          ? `answered "${text}"`
          : type === 'beforeunload'
            ? 'left the page'
            : 'answered OK'
        : 'answered Cancel'
  const hint =
    !planned && !accept
      ? ` To answer OK instead, call browser_dialog first (accept: true${
          type === 'prompt' ? ', and text' : ''
        }), then repeat the action.`
      : ''
  const said = message ? `: "${message.slice(0, 300)}"` : ''
  const notes = dialogNotes.get(paneId) ?? []
  notes.push(`The page showed ${what}${said} — ${how}.${hint}`)
  dialogNotes.set(paneId, notes.slice(-5))
}

export function answerDialog(
  paneId: string,
  type: DialogType,
  message: string,
  defaultPrompt = '',
  /** What it says is not for the agent. */
  unheard = false
): { accept: boolean; text: string } {
  const plan = dialogPlans.get(paneId)
  dialogPlans.delete(paneId)
  const accept = plan ? plan.accept : type === 'alert' || type === 'beforeunload'
  const text = type === 'prompt' && accept ? (plan?.text ?? defaultPrompt) : ''
  noteDialog(paneId, type, unheard ? '' : message, accept, unheard ? (plan?.text ?? '') : text, !!plan)
  return { accept, text }
}

/** What the page said in dialogs since the last tool result, once. */
function takeDialogNotes(paneId: string): string[] {
  const notes = dialogNotes.get(paneId) ?? []
  dialogNotes.delete(paneId)
  return notes
}

/** A tool's answer, with anything a dialog said while it ran. */
async function withDialogs(paneId: string, result: string, settleMs = 60): Promise<string> {
  // A dialog raised by a click arrives a moment after the click returns.
  if (settleMs) await new Promise((r) => setTimeout(r, settleMs))
  // What the page's own prompt() wrote down (see PROMPT_SHIM_JS). A plan a
  // confirm already used is taken back from the page, and one a prompt used is
  // forgotten here: it was for one dialog, whichever kind came.
  if (!externalBrowserForPane(paneId)) {
    const keep = dialogPlans.has(paneId)
    const seen = (await getPaneWebContents(paneId)
      ?.executeJavaScript(
        `(() => { const d = window.__coveDialogs || []; if (window.__coveDialogs) window.__coveDialogs = []; ${
          keep ? '' : 'window.__covePrompt = null;'
        } return d; })()`
      )
      .catch(() => [])) as
      { message: string; accept: boolean; text: string; planned: boolean }[] | undefined
    for (const d of seen ?? []) {
      if (d.planned) dialogPlans.delete(paneId)
      noteDialog(paneId, 'prompt', d.message, d.accept, d.text, d.planned)
    }
  }
  await choosers.get(paneId)?.watch.settled()
  const notes = takeDialogNotes(paneId)
  return notes.length ? `${result}\n${notes.join('\n')}` : result
}

const dialogHooked = new WeakSet<WebContents>()

/**
 * The built-in pane: Electron asks its own listener to show a native box for
 * each dialog. Stand in front of it — answer while the agent is acting, and
 * hand the rest (the user's own browsing) to the box as before.
 */
function hookDialogs(contents: WebContents, paneId: string): void {
  if (dialogHooked.has(contents)) return
  dialogHooked.add(contents)
  type Answer = (accept: boolean, text?: string) => void
  type Info = { dialogType?: string; messageText?: string; defaultPromptText?: string }
  // In every document of this pane from here on, and in the one showing now.
  const shim = (): void => void contents.executeJavaScript(PROMPT_SHIM_JS).catch(() => {})
  contents.on('dom-ready', () => {
    shim()
    const plan = dialogPlans.get(paneId)
    if (plan)
      void contents
        .executeJavaScript(
          `window.__covePrompt = ${JSON.stringify({ accept: plan.accept, text: plan.text ?? null })}; true`
        )
        .catch(() => {})
  })
  shim()
  const emitter = contents as unknown as NodeJS.EventEmitter
  const native = emitter.listeners('-run-dialog') as ((info: Info, cb: Answer) => void)[]
  emitter.removeAllListeners('-run-dialog')
  emitter.on('-run-dialog', (info: Info, callback: Answer) => {
    if (!agentActing(paneId)) {
      if (native.length) for (const l of native) l.call(contents, info, callback)
      else callback(false, '')
      return
    }
    const type = (
      info.dialogType === 'prompt' || info.dialogType === 'confirm' ? info.dialogType : 'alert'
    ) as DialogType
    const a = answerDialog(paneId, type, info.messageText ?? '', info.defaultPromptText ?? '')
    callback(a.accept, a.text)
  })
  // A page that asks "leave?" simply stays put unless told otherwise, which to
  // an agent is a navigation that did nothing.
  contents.on('will-prevent-unload', (e) => {
    // Superagent's own fresh load before a sign-in always leaves: a "stay on this
    // page?" an agent planted must not keep its script alive under the fill.
    if (isSealed(paneId)) return e.preventDefault()
    if (!agentActing(paneId)) return
    if (answerDialog(paneId, 'beforeunload', '').accept) e.preventDefault()
  })
}

const listening = new WeakSet<ExternalPage>()

/**
 * The user is signing in to Google in this pane: wait for them rather than fail
 * at once — an agent told "try again later" tries again straight away.
 */
async function untilSignedIn(paneId: string, opts: Quiet = {}): Promise<void> {
  if (opts.quiet) return
  const until = Date.now() + (process.env.COVE_E2E_QUIET === '1' ? 1500 : 120_000)
  // Refused outright: waiting gets nowhere — the agent is told to switch browsers.
  while (isHandsOff(paneId) && !isSignInRefused(paneId) && Date.now() < until)
    await new Promise((r) => setTimeout(r, 500))
}

const NO_PAGE =
  'No page is open in this tab of the browser: it is new, or the person closed the page. browser_navigate opens one; browser_tabs lists the others.'

/** Looking in one document of several failed: on to the next, unless there is no page to look in at all. */
function notHere(e: Error): null {
  if (e.message === NO_PAGE) throw e
  return null
}

/** The page this pane's tools act on: its tab in the project's external browser, or the pane. */
async function driver(paneId: string, opts: Quiet = {}): Promise<PageDriver> {
  const page = await driverInner(paneId, opts)
  if (opts.internal || opts.quiet) return page
  // Every use checks again: a call that began before a sign-in sealed the page
  // (a wait_for loop, a slow script) stops at its next step.
  const check = (): void => assertNotSealed(paneId, opts)
  const contents = externalBrowserForPane(paneId) ? null : getPaneWebContents(paneId)
  const empty = (): boolean => !!contents && !contents.isDestroyed() && !contents.getURL() && !contents.isLoading()
  // A pane that never had a page answers no script: it would only time out. A new one gets its page in a moment.
  const somePage = async (): Promise<void> => {
    if (!empty()) return
    await pollUntil(() => !empty(), 1000)
    check()
    if (empty()) throw new Error(NO_PAGE)
  }
  return {
    loadURL: (url) => (check(), page.loadURL(url)),
    getURL: () => (check(), page.getURL()),
    executeJavaScript: async (expression) => {
      check()
      await somePage()
      return page.executeJavaScript(expression)
    },
    sendCommand: async <T>(method: string, params?: Record<string, unknown>) => {
      check()
      await somePage()
      return page.sendCommand<T>(method, params)
    }
  }
}

async function driverInner(paneId: string, opts: Quiet = {}): Promise<PageDriver> {
  assertNotStopped(paneId)
  if (!opts.quiet && !opts.internal && isHeld(paneId)) await holdHooks.settle(basePaneOf(paneId))
  assertNotSealed(paneId, opts)
  await untilSignedIn(paneId, opts)
  const external = externalBrowserForPane(paneId)
  if (!opts.quiet) {
    lastToolAt.set(paneId, Date.now())
    toolListener(paneId)
  }
  if (!external) {
    const contents = wc(paneId, opts)
    hookDialogs(contents, paneId)
    return {
      loadURL: (url) => loadAddress(contents, url),
      getURL: async () => bareAddress(contents.getURL()),
      executeJavaScript: (expression) => contents.executeJavaScript(expression),
      sendCommand: <T>(method: string, params?: Record<string, unknown>) =>
        ensureDebugger(paneId, opts).debugger.sendCommand(method, params) as Promise<T>
    }
  }
  if (!opts.quiet) signalActivity(paneId)
  const page = await externalPage(paneId, external)
  if (!opts.quiet && !opts.internal) agentWorksOn(paneId, page)
  if (!listening.has(page)) {
    listening.add(page)
    // Nothing is written down of a page with a login in its address: it can say it in any spelling. What was
    // written just before that was known goes too, and what comes in after such a page is left is not taken.
    page.onLogin(() => {
      for (const kept of [consoleBuffers, netBuffers, dialogNotes]) kept.delete(paneId)
    })
    page.session.on((method, params) => {
      if (!page.isUnheard(params)) recordCdpEvent(paneId, method, params)
      // The user's own browser shows the dialog itself; answer it only when it
      // is the agent's doing, so their own browsing keeps its dialogs.
      if (method !== 'Page.javascriptDialogOpening' || !agentActing(paneId)) return
      const p = params as { type?: DialogType; message?: string; defaultPrompt?: string }
      const a = answerDialog(paneId, p.type ?? 'alert', p.message ?? '', p.defaultPrompt ?? '', page.isUnheard())
      void page.session
        .send('Page.handleJavaScriptDialog', { accept: a.accept, promptText: a.text })
        .catch(() => {})
    })
  }
  if (opts.quiet || opts.internal || opts.looks) return page
  // Told which steps are the agent's, so a page the person opens in that tab is not taken for its own.
  return {
    loadURL: (url) => agentActs(page, true, () => page.loadURL(url)),
    getURL: () => page.getURL(),
    executeJavaScript: (expression) =>
      agentActs(page, /^(history|location)\./.test(expression), () =>
        page.executeJavaScript(expression)
      ),
    sendCommand: <T>(method: string, params?: Record<string, unknown>) =>
      method.startsWith('Input.')
        ? agentActs(page, false, () => page.sendCommand<T>(method, params))
        : page.sendCommand<T>(method, params)
  }
}

// Attaching the CDP debugger flips navigator.webdriver → true, which hostile
// sites (X, Google) read as a bot and block. This masks it back to false on the
// user's own browser/logins. Runs before any page script on every document.
const WEBDRIVER_MASK =
  "Object.defineProperty(navigator,'webdriver',{get:()=>false,configurable:true});"

function ensureDebugger(paneId: string, opts: Quiet = {}): WebContents {
  // Reattaching mid-sign-in would get the user turned away again.
  if (isHandsOff(paneId))
    throw new Error(isSignInRefused(paneId) ? SIGN_IN_REFUSED_MESSAGE : HANDS_OFF_MESSAGE)
  const contents = wc(paneId, opts)
  if (!attached.has(paneId)) {
    contents.debugger.attach('1.3')
    attached.add(paneId)
    contents.once('destroyed', () => {
      // Another page may have the pane by now (browser.ts pageFor).
      const now = paneForOffer(paneId)?.view.webContents
      if (now && now !== contents) return
      attached.delete(paneId)
      consoleBuffers.delete(paneId)
      netBuffers.delete(paneId)
    })
    contents.debugger.on('detach', () => attached.delete(paneId))
    contents.debugger.on('message', (_e, method, params) => recordCdpEvent(paneId, method, params))
    contents.debugger.sendCommand('Runtime.enable').catch(() => {})
    contents.debugger.sendCommand('Network.enable').catch(() => {})
    // The one thing this session must undo: attaching the debugger flips
    // navigator.webdriver true, so mask it back to false. Nothing else is
    // spoofed — the pane presents as the honest Chromium it is, the same
    // whether the agent is driving or you are (see the note by
    // applyBrowserIdentity), so its story never changes mid-session.
    contents.debugger
      .sendCommand('Page.enable')
      .then(() =>
        contents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
          source: WEBDRIVER_MASK
        })
      )
      .catch(() => {})
    contents.executeJavaScript(WEBDRIVER_MASK).catch(() => {})
  }
  return contents
}

/** Runs before the page's own scripts, in every page and frame of this pane from now on. The pane has shown a page already. */
export async function firstInEveryPage(paneId: string, source: string, everywhere = false): Promise<void> {
  const contents = ensureDebugger(paneId, { quiet: true })
  await contents.debugger.sendCommand('Page.enable')
  await contents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source })
  if (!everywhere) return
  // A frame of another site has a process of its own, and a worker no page: each is held until it has it too.
  const send = (m: string, p: object, sid?: string): Promise<unknown> => contents.debugger.sendCommand(m, p, sid)
  const follow = (sid?: string): Promise<unknown> => send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sid)
  contents.debugger.on('message', (_e, method, p) => {
    if (method !== 'Target.attachedToTarget') return
    const sid = p.sessionId as string
    const page = p.targetInfo?.type === 'iframe'
    void (async () => {
      if (page) {
        await send('Page.enable', {}, sid)
        await send('Page.addScriptToEvaluateOnNewDocument', { source }, sid)
      }
      await Promise.all([send('Runtime.evaluate', { expression: source }, sid), follow(sid).catch(() => undefined), send('Runtime.runIfWaitingForDebugger', {}, sid)])
    })().catch(() => undefined)
  })
  await follow()
}

/** Poll until `check` is true or the timeout elapses. Used to await a lazily-created pane. */
async function pollUntil(check: () => boolean, timeoutMs: number): Promise<void> {
  const start = Date.now()
  while (!check() && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 50))
  }
}

/**
 * Reject if `p` doesn't settle within `ms`. executeJavaScript against a page that
 * never becomes idle (heavy SPAs, a stuck load) can hang forever — a hang inside a
 * routine used to burn the whole 5-minute budget silently. This turns it into a
 * normal tool error the agent can see and recover from.
 */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
  })
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer)) as Promise<T>
}

export async function navigate(paneId: string, url: string, opts: Quiet = {}): Promise<string> {
  // The whole call runs behind the focus guard: pane creation, attachment and
  // the load itself are all points where the page can ask macOS to raise us.
  return withoutStealingFocus(() => navigateInner(paneId, url, opts), paneId)
}

async function navigateInner(paneId: string, url: string, given: Quiet = {}): Promise<string> {
  const opts: Quiet = { ...given, leaves: true }
  await untilSignedIn(paneId, opts)
  // The project browses in the user's real browser: open the pane so its live
  // view shows, then drive that tab. None of the built-in pane's cold-start
  // dance applies — there's no WebContents to wait for.
  if (externalBrowserForPane(paneId)) {
    if (!opts.quiet) broadcastToWindows('browser:request-open', paneId)
    const page = await driver(paneId, opts)
    await page.loadURL(normalizeUrl(url))
    return page.getURL()
  }
  // Cold start: the agent may drive the browser before the user has opened the
  // preview, so no pane exists yet. Ask the renderer to open it — EXCEPT for
  // routine panes, which carry a "::routine" suffix and run offscreen. Note the
  // suffix test is "::routine" specifically: a per-chat pane is "<ws>::<chatId>"
  // and DOES need the reveal (this gate used to be `.includes('::')`, which
  // silently skipped every per-chat pane — "there's no pane to drive").
  // A quiet navigate (the phone opening a page) needs the pane to exist already
  // — the phone's handler makes a hidden one — and must not reveal it.
  if (!paneId.endsWith('::routine') && !opts.quiet) {
    // Always ask the UI to reveal the pane. A pane whose WebContents already
    // exists but is *hidden* (the user closed the preview) would otherwise be
    // navigated invisibly — the "sometimes it doesn't open" bug. If no pane
    // exists yet, wait briefly for the renderer to create it.
    const existed = !!getPaneWebContents(paneId)
    broadcastToWindows('browser:request-open', paneId)
    if (!existed) {
      await pollUntil(() => !!getPaneWebContents(paneId), 3000)
      paneLog(
        'agent-navigate-coldstart',
        paneId,
        getPaneWebContents(paneId) ? 'pane-appeared' : 'PANE-NEVER-APPEARED'
      )
      // The renderer's pane mount fires its own initial load (saved URL or the
      // empty state) right after creation — navigating in the same tick got our
      // load ERR_ABORTED and left the pane blank (seen live: levantto-shop).
      // Let the mount settle before we drive it.
      await new Promise((r) => setTimeout(r, 350))
    }
  }
  const target = normalizeUrl(url)
  // A new page when this one is closed to agents and the address is not.
  let contents = wc(paneId, opts)
  contents = pageFor(paneId, target) ?? contents
  // The agent drives the user's own browser on their own machine — real sites
  // included (that's the whole point of browser automation / routines).
  paneLog('load-start', paneId, loggedAddress(target, 60))
  markAgentLoad(paneId)
  try {
    await authAware(paneId, loadAddress(contents, target))
    paneLog('load-done', paneId)
  } catch (err) {
    if (/ERR_ABORTED/.test(String(err))) {
      // Superseded by a competing navigation (pane init, a redirect) — ours
      // still matters, so try once more after the dust settles.
      paneLog('agent-navigate-aborted-retry', paneId, loggedAddress(target, 120))
      await new Promise((r) => setTimeout(r, 600))
      contents = wc(paneId, opts)
      await authAware(paneId, loadAddress(contents, target))
    } else {
      // A rejected loadURL leaves the pane blank — the empty-pane report.
      // Record it here too (did-fail-load in browser.ts has the event view).
      paneLog(
        'agent-navigate-failed',
        paneId,
        // The error repeats the address: only its code.
        `${loggedAddress(target, 120)} ${/ERR_\w+( \(-?\d+\))?/.exec(String(err))?.[0] ?? 'failed'}`
      )
      throw err
    }
  }
  markAgentLoad(paneId)
  paneLog('agent-navigate', paneId, loggedAddress(contents.getURL(), 120))
  return bareAddress(contents.getURL())
}

/** How long a screenshot may take before the agent is told instead of left waiting. */
export const SCREENSHOT_TIMEOUT_MS = 15_000

export async function screenshot(paneId: string, opts: Quiet = {}): Promise<string> {
  return withoutStealingFocus(async () => {
    const page = await driver(paneId, opts)
    // The browser's own error page prints the address: a login in it would be in the picture, where no text is hidden.
    const at = fullAddress(paneId)
    if (bareAddress(at) !== at && /^chrome-error:/.test(await page.getURL()))
      throw new Error('This page did not open, and its address has a password in it, so there is no picture of it.')
    // driver() parks a pane the window is not showing, so it paints (see keepPainting).
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const { data } = await Promise.race([
        page.sendCommand<{ data: string }>('Page.captureScreenshot', { format: 'png' }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  'The screenshot timed out: the browser did not paint. The pane is open for the person, so do not ask them to open it. Try browser_read_page, or browser_navigate again.'
                )
              ),
            SCREENSHOT_TIMEOUT_MS
          )
        })
      ])
      return data
    } finally {
      if (timer) clearTimeout(timer)
    }
  })
}

/**
 * One document the page scripts are run in: the page itself, or a frame on
 * another origin, which the page's own script cannot see into.
 */
interface Root {
  /** '' for the page; for a frame, what the agent is told it is. */
  label: string
  /** The host of a frame from another site; '' for the page. */
  host: string
  exec(js: string): Promise<unknown>
  /** Where this document starts on the page (0,0 for the page itself), scrolling
   *  its frame into view first when asked. Null when the frame is not showing. */
  corner(reveal: boolean): Promise<{ x: number; y: number; w: number; h: number } | null>
}

const MAX_FOREIGN_FRAMES = 8

function frameOrigin(f: WebFrameMain): string {
  try {
    return f.origin
  } catch {
    return ''
  }
}

/**
 * The page, then each frame on a different origin from the one around it — a
 * card form, an embedded editor, a consent box. Frames on the same origin are
 * read from their parent and need no entry of their own. Only the built-in
 * pane can reach into another origin's frame this way.
 */
function rootsOf(paneId: string, page: PageDriver): Root[] {
  const top: Root = {
    label: '',
    host: '',
    exec: (js) => page.executeJavaScript(js),
    corner: async () => ({ x: 0, y: 0, w: Infinity, h: Infinity })
  }
  if (externalBrowserForPane(paneId)) return [top]
  const contents = getPaneWebContents(paneId)
  if (!contents) return [top]
  let frames: WebFrameMain[] = []
  try {
    frames = contents.mainFrame.framesInSubtree.filter(
      (f) => f !== contents.mainFrame && !!f.parent && frameOrigin(f) !== frameOrigin(f.parent)
    )
  } catch {
    frames = []
  }
  return [
    top,
    ...frames.slice(0, MAX_FOREIGN_FRAMES).map((frame): Root => {
      let host = frame.url
      try {
        host = new URL(frame.url).host || frame.url
      } catch {
        // an about: or data: frame — its whole address is its name
      }
      return {
        label: `iframe ${host}`.slice(0, 80),
        host: foreignHost({ url: '' }, { url: frame.url, securityOrigin: frameOrigin(frame) }),
        exec: (js) => frame.executeJavaScript(js),
        corner: async (reveal) => {
          // From the outermost frame in: each parent says where its child sits.
          const chain: WebFrameMain[] = []
          for (let f: WebFrameMain | null = frame; f && f.parent; f = f.parent) chain.unshift(f)
          let x = 0
          let y = 0
          let w = 0
          let h = 0
          for (const f of chain) {
            const parent = f.parent!
            const c = (await parent.executeJavaScript(
              frameCornerJs(f.url, f.name, parent.frames.indexOf(f), reveal)
            )) as { x: number; y: number; w: number; h: number } | null
            if (!c) return null
            x += c.x
            y += c.y
            w = c.w
            h = c.h
          }
          return { x, y, w, h }
        }
      }
    })
  ]
}

/** Which document each run of element numbers belongs to, from the last read. */
const segments = new Map<string, { base: number; count: number; root: Root }[]>()

interface FrameRead {
  url: string
  title: string
  text: string
  textLength: number
  elements: (Record<string, unknown> & { index: number; cx: number; cy: number })[]
  moreElements: number
  fileInputs: Record<string, unknown>[]
  scroll: Record<string, unknown>
}

export async function readPage(paneId: string, textOffset = 0): Promise<unknown> {
  const page = await driver(paneId)
  const roots = rootsOf(paneId, page)
  const top = (await withTimeout(
    roots[0].exec(readFrameJs(textOffset)),
    15000,
    'read_page'
  )) as FrameRead
  const elements = [...top.elements]
  const segs = [{ base: 0, count: top.elements.length, root: roots[0] }]
  const frames: Record<string, unknown>[] = []
  for (const root of roots.slice(1)) {
    try {
      const corner = await withTimeout(root.corner(false), 3000, 'frame')
      // Not showing, or a tracking pixel: nothing in it to read or press.
      if (!corner || corner.w < 30 || corner.h < 30) continue
      const r = (await withTimeout(root.exec(readFrameJs(0)), 5000, 'read frame')) as FrameRead
      const base = elements.length
      for (const e of r.elements)
        elements.push({
          ...e,
          index: base + e.index,
          frame: root.label,
          cx: Math.round(e.cx + corner.x),
          cy: Math.round(e.cy + corner.y)
        })
      segs.push({ base, count: r.elements.length, root })
      frames.push({
        frame: root.label,
        url: r.url,
        title: r.title || undefined,
        text: r.text.slice(0, 3000) || undefined,
        fileInputs: r.fileInputs.length || undefined
      })
    } catch {
      // A frame that went away or will not answer is not worth failing the read.
    }
  }
  segments.set(paneId, segs)
  const end = textOffset + top.text.length
  const dialogs = takeDialogNotes(paneId)
  return {
    url: top.url,
    title: top.title,
    text: top.text,
    ...(textOffset ? { textOffset } : {}),
    ...(end < top.textLength
      ? {
          textMore: `${top.textLength - end} more characters: call browser_read_page with textOffset ${end}`
        }
      : {}),
    elements,
    ...(top.moreElements
      ? {
          moreElements: `${top.moreElements} more not listed — scroll (browser_scroll) or click by text`
        }
      : {}),
    ...(top.fileInputs.length ? { fileInputs: top.fileInputs } : {}),
    scroll: top.scroll,
    ...(frames.length ? { frames } : {}),
    ...(dialogs.length ? { dialogs } : {})
  }
}

export interface PointTarget {
  index?: number
  text?: string
  x?: number
  y?: number
}

/** The document an element number belongs to, and its number there. */
function segmentFor(
  paneId: string,
  page: PageDriver,
  index: number
): { root: Root; local: number } {
  const seg = (segments.get(paneId) ?? []).find((s) => index >= s.base && index < s.base + s.count)
  // Never read, or read before a reload: the page itself, as numbered.
  return seg
    ? { root: seg.root, local: index - seg.base }
    : { root: rootsOf(paneId, page)[0], local: index }
}

function describeTarget(t: PointTarget): string {
  return t.index !== undefined
    ? `Element index ${t.index} not found — call browser_read_page again (indices shift when the page changes)`
    : `No visible element matching text "${t.text}" — if it's not a standard link/button (a styled div/span with its own click handler, common in dashboards), take a browser_screenshot and click its x,y instead`
}

/**
 * Where on the page a target is, in CSS pixels, scrolled into view. A point
 * off a screenshot, an element number from the last read, or visible text
 * looked for in the page and then in each frame.
 */
async function locate(
  paneId: string,
  page: PageDriver,
  target: PointTarget
): Promise<{ x: number; y: number }> {
  // x/y bypasses element lookup entirely — the fallback for a target
  // read_page's selector list can't see at all: a <div>/<span> styled as a
  // control with only a JS click handler, no semantic tag or role. Pick the
  // point off a browser_screenshot the same way sim_tap clicks a simulator
  // by pixel rather than by widget.
  //
  // Page.captureScreenshot returns physical device pixels (2x on a Retina
  // pane), but Input.dispatchMouseEvent — and every coordinate read_page
  // hands out, via getBoundingClientRect — is in CSS pixels. Reading a
  // screenshot's pixels straight into a click would land at half the
  // intended offset on any Retina display; scale by the pane's own
  // devicePixelRatio so a screenshot coordinate always lands correctly.
  if (target.x !== undefined && target.y !== undefined) {
    const dpr = (await page.executeJavaScript('window.devicePixelRatio || 1')) as number
    return { x: Math.round(target.x / dpr), y: Math.round(target.y / dpr) }
  }
  const within = async (
    root: Root,
    t: { index?: number; text?: string }
  ): Promise<{ x: number; y: number } | null> => {
    if (root.label && !(await root.corner(true))) return null
    const pos = (await withTimeout(root.exec(locateJs(t)), 8000, 'locate element')) as {
      x: number
      y: number
    } | null
    if (!pos) return null
    const corner = await root.corner(false)
    return corner ? { x: Math.round(pos.x + corner.x), y: Math.round(pos.y + corner.y) } : null
  }
  if (target.index !== undefined) {
    const { root, local } = segmentFor(paneId, page, target.index)
    const pos = await within(root, { index: local })
    if (pos) return pos
  } else if (target.text) {
    for (const root of rootsOf(paneId, page)) {
      const pos = await within(root, { text: target.text }).catch(notHere)
      if (pos) return pos
    }
  }
  throw new Error(describeTarget(target))
}

/**
 * Move the pointer onto a target and say where it ended up. Arriving can move
 * the target: the menu the pointer just left closes and everything below it
 * shifts up, so the press that follows would land on whatever slid into that
 * spot. An element is looked up again once the pointer is there, and followed.
 */
async function pointTo(
  paneId: string,
  page: PageDriver,
  target: PointTarget,
  first?: { x: number; y: number }
): Promise<{ x: number; y: number }> {
  let pos = first ?? (await locate(paneId, page, target))
  await page.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
  if (target.x !== undefined && target.y !== undefined) return pos
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 30))
    const now = await locate(paneId, page, target).catch(() => pos)
    if (Math.abs(now.x - pos.x) < 2 && Math.abs(now.y - pos.y) < 2) break
    pos = now
    await page.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
  }
  return pos
}

export async function click(paneId: string, target: PointTarget): Promise<string> {
  // A click usually navigates — same activation risk as navigate().
  return withoutStealingFocus(() => clickInner(paneId, target), paneId)
}

/** The agent's own press: the page must not take it for the person's (keyboard-owner.ts). */
async function asAgent<T>(
  paneId: string,
  press: () => Promise<T>,
  kind: InputKind = 'pointerdown'
): Promise<T> {
  const done = playingInput(paneId)
  // One press is the agent's; a second one while it is under way is not (file-chooser.ts).
  const heard = choosers.get(paneId)?.watch.expect([kind])
  agentInputAt.set(paneId, Date.now())
  try {
    return await press()
  } finally {
    heard?.()
    done()
  }
}

/** When an agent last pressed or typed in a pane. */
const agentInputAt = new Map<string, number>()
/** When a person did, for a pane whose file windows were never held yet. */
const personInputAt = new Map<string, number>()
onPaneInput((paneId, kind) => {
  const held = choosers.get(paneId)
  if (held) held.watch.saw(kind)
  else personInputAt.set(paneId, Date.now())
})

async function clickInner(paneId: string, target: PointTarget): Promise<string> {
  const page = await driver(paneId)
  await holdFileWindows(paneId, page)
  const pos = await press(paneId, page, target)
  return withDialogs(paneId, `clicked at ${pos.x},${pos.y}`)
}

async function press(
  paneId: string,
  page: PageDriver,
  target: PointTarget
): Promise<{ x: number; y: number }> {
  // Hover first: some SPA buttons (React/pointer-event handlers) only react to a
  // click after a pointer-enter, and it moves the cursor onto the target so the
  // press/release land on the element the framework expects.
  const pos = await pointTo(paneId, page, target)
  const base = { x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 }
  await asAgent(paneId, () =>
    page.sendCommand('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' })
  )
  await asAgent(
    paneId,
    () => page.sendCommand('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' }),
    'pointerup'
  )
  return pos
}

/** Put the pointer on something without pressing: a menu that opens on hover, a tooltip. */
export async function hover(paneId: string, target: PointTarget): Promise<string> {
  return withoutStealingFocus(async () => {
    const page = await driver(paneId)
    const pos = await pointTo(paneId, page, target)
    return withDialogs(paneId, `pointer at ${pos.x},${pos.y}`)
  })
}

/**
 * Press on one thing, move to another, let go: a slider, a card across a
 * board, a divider. The pointer travels in steps because the libraries that
 * implement dragging wait to see it move before they believe it is a drag.
 *
 * An element marked draggable uses the browser's own drag-and-drop, which
 * synthetic mouse input does not start; for those the drag events are raised
 * on the page instead.
 */
export async function drag(paneId: string, from: PointTarget, to: PointTarget): Promise<string> {
  return withoutStealingFocus(async () => {
    const page = await driver(paneId)
    // The far end first: finding it may scroll the page. Then the pointer goes
    // to the start, which is found last and so is where it is said to be.
    let b = await locate(paneId, page, to)
    const start = await pointTo(paneId, page, from)
    if (to.x === undefined) b = await locate(paneId, page, to).catch(() => b)
    const native = (await page
      .executeJavaScript(
        `(() => {
          const at = (p) => document.elementFromPoint(p.x, p.y);
          const src = at(${JSON.stringify(start)});
          const item = src && src.closest('[draggable="true"]');
          if (!item) return false;
          const dst = at(${JSON.stringify(b)}) || document.body;
          const data = new DataTransfer();
          const fire = (el, type, p) => el.dispatchEvent(new DragEvent(type, {
            bubbles: true, cancelable: true, composed: true, dataTransfer: data, clientX: p.x, clientY: p.y }));
          fire(item, 'dragstart', ${JSON.stringify(start)});
          fire(dst, 'dragenter', ${JSON.stringify(b)});
          fire(dst, 'dragover', ${JSON.stringify(b)});
          fire(dst, 'drop', ${JSON.stringify(b)});
          fire(item, 'dragend', ${JSON.stringify(b)});
          return true;
        })()`
      )
      .catch(() => false)) as boolean
    if (!native) {
      const mouse = (
        type: string,
        p: { x: number; y: number },
        buttons: number
      ): Promise<unknown> =>
        page.sendCommand('Input.dispatchMouseEvent', {
          type,
          x: p.x,
          y: p.y,
          button: 'left',
          buttons,
          clickCount: type === 'mouseMoved' ? 0 : 1
        })
      await asAgent(paneId, () => mouse('mousePressed', start, 1))
      const steps = 12
      for (let i = 1; i <= steps; i++) {
        await mouse(
          'mouseMoved',
          {
            x: Math.round(start.x + ((b.x - start.x) * i) / steps),
            y: Math.round(start.y + ((b.y - start.y) * i) / steps)
          },
          1
        )
        await new Promise((r) => setTimeout(r, 16))
      }
      await asAgent(paneId, () => mouse('mouseReleased', b, 0), 'pointerup')
    }
    return withDialogs(paneId, `dragged from ${start.x},${start.y} to ${b.x},${b.y}`)
  }, paneId)
}

/** Choose in a native <select>, whose own list is an OS popup no tool can press. */
export async function selectOption(
  paneId: string,
  target: { index?: number; text?: string },
  options: string[]
): Promise<string> {
  const page = await driver(paneId)
  if (target.index === undefined && !target.text)
    throw new Error('Say which select: its index from browser_read_page, or its label as text.')
  const tries: { root: Root; t: { index?: number; text?: string } }[] =
    target.index !== undefined
      ? (() => {
          const { root, local } = segmentFor(paneId, page, target.index!)
          return [{ root, t: { index: local } }]
        })()
      : rootsOf(paneId, page).map((root) => ({ root, t: { text: target.text } }))
  let last: Record<string, unknown> = { error: 'not found' }
  for (const { root, t } of tries) {
    const res = (await withTimeout(root.exec(selectJs(t, options)), 8000, 'select').catch(notHere)) as Record<
      string,
      unknown
    > | null
    if (!res) continue
    if (Array.isArray(res.selected))
      return withDialogs(paneId, `selected ${(res.selected as string[]).join(', ')}`)
    last = res
    if (res.error !== 'not found') break
  }
  if (last.error === 'not a select')
    throw new Error(
      `That is a ${last.role ?? last.tag}, not a native select — a custom dropdown. Click it, then click the option in the list it opens.`
    )
  if (last.error === 'no such option')
    throw new Error(
      `No option matching ${(last.missing as string[]).map((m) => `"${m}"`).join(', ')}. The options are: ${(last.options as string[]).join(' | ')}`
    )
  if (last.error === 'option disabled' || last.error === 'select disabled')
    throw new Error(`Cannot choose it: the ${last.error}.`)
  throw new Error(describeTarget(target))
}

/**
 * The file windows held back per pane (file-chooser.ts), and the debugger session
 * or tab they are held on: a new one starts over.
 */
const choosers = new Map<string, { on: object; watch: ChooserWatch }>()
/** Panes whose upload is answering the file window itself: nothing to tell the agent. */
const uploading = new Set<string>()

function noteChooser(paneId: string, p: PendingChooser): void {
  if (uploading.has(paneId)) return
  const notes = dialogNotes.get(paneId) ?? []
  notes.push(
    `The page asked for ${p.multiple ? 'files' : 'a file'}. No file window was opened: call browser_upload_file with the paths${
      p.foreign ? ` and frame: "${p.foreign}" (the request came from a frame of that site)` : ''
    } and it gets ${p.multiple ? 'them' : 'it'}.`
  )
  dialogNotes.set(paneId, notes.slice(-5))
}

async function chooserWatch(paneId: string): Promise<ChooserWatch> {
  const external = externalBrowserForPane(paneId)
  const page = external ? await externalPage(paneId, external) : undefined
  const contents = page ? undefined : ensureDebugger(paneId)
  const on: object = page ?? contents!
  const have = choosers.get(paneId)
  if (have && have.on === on) return have.watch
  const watch = new ChooserWatch(
    page
      ? {
          send: (m, p, sid) => (sid ? page.session.child(sid) : page.session).send(m, p),
          on: (fn) => {
            page.session.on(fn)
            const kids = new Set<string>()
            const follow = (method: string, params: Record<string, unknown>): void => {
              const sid = String(params.sessionId ?? '')
              if (method !== 'Target.attachedToTarget' || !sid || kids.has(sid)) return
              kids.add(sid)
              const off = page.session.child(sid).on((m, p) => {
                fn(m, p, sid)
                follow(m, p)
              })
              const gone = page.session.on((m, p) => {
                if (m !== 'Target.detachedFromTarget' || p.sessionId !== sid) return
                kids.delete(sid)
                off()
                gone()
              })
            }
            page.session.on(follow)
          }
        }
      : {
          // Never attaches by itself: a pane that was let go stays let go.
          send: async (m, p, sid) => contents!.debugger.sendCommand(m, p ?? {}, sid),
          on: (fn) =>
            void contents!.debugger.on('message', (_e, m, p, sid) => fn(m, p, sid || undefined))
        },
    (p) => noteChooser(paneId, p),
    !!page
  )
  watch.personAt = have?.watch.personAt ?? personInputAt.get(paneId) ?? -Infinity
  personInputAt.delete(paneId)
  choosers.set(paneId, { on, watch })
  if (contents) {
    // Holding ends with the debugger; what is attached next starts afresh.
    const drop = (): void => {
      if (choosers.get(paneId)?.watch === watch) choosers.delete(paneId)
      void watch.disarm()
    }
    contents.debugger.once('detach', drop)
    contents.once('destroyed', drop)
  }
  return watch
}

/**
 * Before a press: a file window it asks for is held for browser_upload_file. Null when nothing is
 * held: the person pressed something here a moment ago, and a file window could be theirs.
 */
async function holdFileWindows(paneId: string, page: PageDriver): Promise<ChooserWatch | null> {
  try {
    const watch = await chooserWatch(paneId)
    // In the person's own browser nobody listened until now: a page that was just pressed on,
    // and not by the agent, was pressed on by them.
    if (
      externalBrowserForPane(paneId) &&
      Date.now() - (agentInputAt.get(paneId) ?? -Infinity) > PERSON_MS &&
      (await withTimeout(
        page.executeJavaScript('!!navigator.userActivation?.isActive'),
        1000,
        'activation'
      ).catch(() => false))
    )
      watch.personAt = Date.now()
    watch.pending = null
    if (!(await watch.arm())) return null
    const roots = rootsOf(paneId, page)
    const set = (on: boolean): Promise<unknown> =>
      Promise.all(
        roots.map((r) => withTimeout(r.exec(pickersJs(on)), 1000, 'pickers').catch(() => {}))
      )
    await set(true)
    const old = pickerTimers.get(paneId)
    if (old) clearTimeout(old)
    const t = setTimeout(() => {
      pickerTimers.delete(paneId)
      if (!isSealed(paneId)) void set(false)
    }, ARMED_MS)
    t.unref?.()
    pickerTimers.set(paneId, t)
    return watch
  } catch (err) {
    // The press itself still goes ahead, and says what is wrong if anything is.
    paneLog('hold-file-window-failed', paneId, String(err).slice(0, 160))
    return null
  }
}
const pickerTimers = new Map<string, ReturnType<typeof setTimeout>>()

export interface UploadPick extends PointTarget {
  /** Its number in read_page's `fileInputs`. */
  input?: number
  /** Said by the agent when the files are to go to a frame from this other site. */
  frame?: string
}

interface FileInputAnswer {
  ok?: boolean
  multiple?: boolean
  error?: string
  count?: number
  names?: string[]
}

const ONE_FILE = 'That input takes one file. Give it one, or upload them one at a time.'
/** How long a press may take to bring up a file window or a new file input. */
const PRESS_SETTLE_MS = 2500

/**
 * A file goes to a frame from another site only when that site is named, and a named frame is the
 * only place it goes: the person was told so.
 */
function checkFrame(host: string, said: string | undefined): void {
  if (!host && said)
    throw new Error(
      `Not sent: you named a frame from ${said}, but the file would go to the page itself. Leave frame out if the page is where it belongs.`
    )
  if (!host || (host !== 'unknown' && host === said)) return
  throw new Error(
    host === 'unknown'
      ? 'That is a sandboxed frame whose site cannot be told, so no file was sent. Open the upload page itself with browser_navigate and upload there.'
      : `Not sent: the file would go to a frame from another site, ${host}, not to the page's own. If that is the site's upload service or where the person wants the file, call this again with frame: "${host}". If not, leave it.`
  )
}

/**
 * Give a page files, the way a person would in its file window. In order: the
 * file window the last press asked for; a file input on the page; and, for a
 * button or a drop area, a press on it (answering the file window it asks for,
 * or using the input it brings up) and then a drop on it.
 */
export async function uploadFiles(
  paneId: string,
  paths: string[],
  pick: UploadPick,
  /** What the person saw on the card and allowed, when they were asked. */
  approved?: UploadApproval
): Promise<string> {
  if (!paths.length) throw new Error('No files given.')
  if (pick.frame !== undefined && !frameHost(pick.frame))
    throw new Error('frame must be just the host name of a site, like "upload.example.com".')
  for (const p of paths) {
    if (!isAbsolute(p)) throw new Error(`Give the full path: "${p}" is relative.`)
    let st: ReturnType<typeof statSync>
    try {
      st = statSync(p)
    } catch {
      throw new Error(`No such file: ${p}`)
    }
    if (!st.isFile()) throw new Error(`Not a file: ${p}`)
  }
  return withoutStealingFocus(async () => {
    uploading.add(paneId)
    try {
      return await uploadInner(
        paneId,
        paths.map(realFile),
        {
          ...pick,
          frame: pick.frame?.toLowerCase()
        },
        approved
      )
    } finally {
      uploading.delete(paneId)
    }
  }, paneId)
}

const pointsAt = (pick: UploadPick): boolean =>
  pick.index !== undefined || !!pick.text || pick.x !== undefined

const ASK_AGAIN =
  'Nothing was sent. Look at the page again, and if it is still right, call this again.'

/** What a pick points at, as the person is told it. */
async function aimOf(
  paneId: string,
  page: PageDriver,
  pick: UploadPick
): Promise<UploadSeen['aim'] | undefined> {
  const seg = pick.index !== undefined ? segmentFor(paneId, page, pick.index) : undefined
  const root = seg?.root ?? rootsOf(paneId, page)[0]
  const aim = (await withTimeout(
    root.exec(
      aimJs({
        index: seg?.local,
        text: seg ? undefined : pick.text,
        x: pick.x,
        y: pick.y,
        input: pick.input
      })
    ),
    3000,
    'upload'
  )) as { kind: 'field' | 'button' | 'area'; name: string } | null
  return aim ? { kind: aim.kind, name: pageName(aim.name) } : undefined
}

/**
 * The page an upload would go to, for the approval card (upload-approval.ts). Only looks: opens no
 * pane or browser, presses nothing.
 */
export async function lookAtUpload(paneId: string, pick: UploadPick): Promise<UploadSeen | null> {
  if (stopped.has(paneId) || isSealed(paneId) || isHandsOff(paneId)) return null
  const contents = getPaneWebContents(paneId)
  const page: PageDriver | undefined = externalBrowserForPane(paneId)
    ? existingExternalPage(paneId)
    : contents && {
        loadURL: async () => {},
        getURL: async () => bareAddress(contents.getURL()),
        executeJavaScript: (js) => contents.executeJavaScript(js),
        sendCommand: async () => {
          throw new Error('only looking')
        }
      }
  if (!page) return null
  const points = pointsAt(pick) || pick.input !== undefined
  const aim = points
    ? ((await aimOf(paneId, page, pick).catch(() => undefined)) ?? { kind: 'missing', name: '' })
    : undefined
  return { ...siteOf(await page.getURL()), ...(aim ? { aim } : {}) }
}

async function uploadInner(
  paneId: string,
  paths: string[],
  pick: UploadPick,
  approved?: UploadApproval
): Promise<string> {
  const page = await driver(paneId)
  const names = paths.map((p) => p.split('/').pop()).join(', ')
  if (approved && approved.files.join('\n') !== paths.join('\n'))
    throw new Error(`A file is not the one the person allowed any more. ${ASK_AGAIN}`)
  // The card could not say which page: a yes to that is a yes to nothing in particular.
  if (approved && !approved.seen)
    throw new Error(`The page could not be read when the person was asked. ${ASK_AGAIN}`)
  if (approved?.seen?.aim?.kind === 'missing')
    throw new Error(
      `What you pointed at was not on the page when the person was asked. ${ASK_AGAIN} Read it with browser_read_page first.`
    )
  const from = approved?.seen ?? siteOf(await page.getURL())
  /** Right before a file leaves: the page is still the one it was meant for. */
  const stillHere = async (): Promise<void> => {
    const now = siteOf(await page.getURL())
    if (now.origin !== from.origin)
      throw new Error(
        `The page is on ${now.site} now, not on ${from.site} as when ${approved ? 'the person allowed this' : 'this began'}. ${ASK_AGAIN}`
      )
    assertNotStopped(paneId)
    assertNotSealed(paneId, {})
  }
  await stillHere()

  const done = (where = ''): Promise<string> =>
    withDialogs(
      paneId,
      `attached ${names}${where} — the page has the file${paths.length > 1 ? 's' : ''} now. Press the page's own Upload or Save button if there is one, then read the page to check it was taken.`
    )

  const answer = async (watch: ChooserWatch, p: PendingChooser): Promise<string> => {
    checkFrame(p.foreign, pick.frame)
    if (paths.length > 1 && !p.multiple) throw new Error(ONE_FILE)
    await stillHere()
    await watch.give(p, paths)
    return done(p.foreign ? ` in the frame from ${p.foreign}` : '')
  }
  /** Into the input the page script settled on: in the page itself, or a frame of its own site. */
  const attach = async (res: FileInputAnswer): Promise<string> => {
    checkFrame('', pick.frame)
    if (paths.length > 1 && !res.multiple) throw new Error(ONE_FILE)
    const ref = await page.sendCommand<{ result?: { objectId?: string } }>('Runtime.evaluate', {
      expression: UPLOAD_TARGET_JS
    })
    const objectId = ref.result?.objectId
    if (!objectId) throw new Error('Lost the file input before the files could be set — try again.')
    await stillHere()
    await page.sendCommand('DOM.setFileInputFiles', { files: paths, objectId })
    return done()
  }
  const severalError = (res: FileInputAnswer): Error =>
    new Error(
      `This page has ${res.count} file inputs: say which with input (0-${res.count! - 1}, see fileInputs in browser_read_page). They are ${res.names?.join('; ')}.`
    )

  const pressable = pointsAt(pick)
  if (!pressable && pick.input === undefined) {
    const watch = choosers.get(paneId)?.watch
    await watch?.settled()
    if (watch?.pending) {
      const alive = await isAlive(paneId, watch.pending)
      if (alive) return answer(watch, watch.pending)
      watch.pending = null
    }
  }

  const aim = pressable || pick.input !== undefined ? await aimOf(paneId, page, pick) : undefined
  const allowedAim = approved?.seen?.aim
  if (allowedAim && (aim?.name !== allowedAim.name || aim.kind !== allowedAim.kind))
    throw new Error(
      `The person allowed “${allowedAim.name}”, and that is ${aim ? `“${aim.name}”` : 'gone'} now. ${ASK_AGAIN}`
    )

  const seg = pick.index !== undefined ? segmentFor(paneId, page, pick.index) : undefined
  if (!seg?.root.label && pick.x === undefined) {
    const res = (await withTimeout(
      page.executeJavaScript(
        fileInputJs({
          index: seg?.local,
          text: pick.index === undefined ? pick.text : undefined,
          input: pick.input
        })
      ),
      8000,
      'find file input'
    )) as FileInputAnswer
    if (res.ok) return attach(res)
    if (res.error === 'several') throw severalError(res)
    if (res.error === 'none')
      throw new Error(
        'There is no file input on this page yet; most sites make one when their Upload button is pressed. ' +
          'Call this again with that button (index or text), or with the drop area (index, text, or x,y from a browser_screenshot): it is pressed for you and the file attached, with no file window. ' +
          'If the button is in a dialog, open the dialog with browser_click first.'
      )
    if (res.error === 'no such input')
      throw new Error(`There is no file input ${pick.input}: this page has ${res.count}.`)
    if (res.error !== 'not a file input') throw new Error(describeTarget(pick))
  }

  // A button, or an area files are dropped on.
  const inPage = (js: string): Promise<unknown> =>
    withTimeout(page.executeJavaScript(js), 5000, 'upload')
  await inPage(markFilesJs)
  const watch = await holdForUpload(paneId, page)
  const at = await locate(paneId, page, pick)
  checkFrame(await watch.siteAt(at.x, at.y), pick.frame)
  await stillHere()
  const pressedAt = Date.now()
  const pos = await press(paneId, page, pick)
  const until = Date.now() + PRESS_SETTLE_MS
  let fresh: FileInputAnswer | null = null
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100))
    await watch.settled()
    if (watch.pending) return answer(watch, watch.pending)
    if (watch.personAt >= pressedAt)
      throw new Error(`The person pressed something in this page at the same moment. ${ASK_AGAIN}`)
    // One more turn after an input shows up: a page often makes one and presses it at once.
    if (fresh?.ok) return attach(fresh)
    fresh = (await inPage(newFileJs).catch(() => null)) as FileInputAnswer | null
    if (fresh?.error === 'several') throw severalError(fresh)
  }

  if (aim?.kind === 'button')
    throw new Error(
      `Pressed “${aim.name}”, but it asked for no file and showed no file input: it is not an upload button. Nothing was sent. ` +
        'Do not press it again. It may have opened a dialog or a menu: call browser_read_page (or browser_screenshot) and call this again with the upload button or drop area that is showing now.'
    )
  const said = await dropFiles(page, watch, paths, pick, pos, paneId, stillHere)
  if (said)
    return withDialogs(
      paneId,
      `dropped ${names} ${said} — read the page to check it took the file${paths.length > 1 ? 's' : ''}`
    )
  throw new Error(
    'Pressed it, but the page asked for no file, showed no file input, and takes no files dropped there. ' +
      'It may have opened a dialog or a menu: call browser_read_page (or browser_screenshot) and call this again with the button or drop area that is showing now.'
  )
}

/** File windows held for an upload's own press: waits out the person's last one. */
async function holdForUpload(paneId: string, page: PageDriver): Promise<ChooserWatch> {
  for (const until = Date.now() + 3 * PERSON_MS; ;) {
    const watch = await holdFileWindows(paneId, page)
    if (watch) return watch
    if (!choosers.get(paneId)?.watch.personActing)
      throw new Error('Could not hold back the file window on this page — try again.')
    if (Date.now() > until)
      throw new Error(
        'The person is using this page right now, so nothing was pressed or sent. Do something else first, or try again in a little while.'
      )
    await new Promise((r) => setTimeout(r, 250))
  }
}

/** Whether the input a page asked with is still there: gone with the page it was on. */
async function isAlive(paneId: string, p: PendingChooser): Promise<boolean> {
  const external = externalBrowserForPane(paneId)
  const params = { objectId: p.objectId, functionDeclaration: 'function () { return true }' }
  try {
    if (external) {
      const s = (await externalPage(paneId, external)).session
      await (p.sessionId ? s.child(p.sessionId) : s).send('Runtime.callFunctionOn', params)
    } else {
      await ensureDebugger(paneId).debugger.sendCommand(
        'Runtime.callFunctionOn',
        params,
        p.sessionId
      )
    }
    return true
  } catch {
    return false
  }
}

/**
 * Drag files from outside onto a point and let go, as from Finder. Asks the page
 * first: a drop it does not take would open the file in place of the page. Whose
 * document is under the point is asked again right before letting go, and which one
 * got the files after: a page can slide a frame in while they are being dragged.
 * Answers where they went, or '' when nothing there takes files.
 */
async function dropFiles(
  page: PageDriver,
  watch: ChooserWatch,
  files: string[],
  pick: UploadPick,
  pos: { x: number; y: number },
  paneId: string,
  stillHere: () => Promise<void>
): Promise<string> {
  // Pressing may have moved it, and the hold may have run out.
  if (!(await watch.arm()))
    throw new Error(`The person pressed something in this page at the same moment. ${ASK_AGAIN}`)
  const at = await locate(paneId, page, pick).catch(() => pos)
  const host = await watch.siteAt(at.x, at.y)
  checkFrame(host, pick.frame)
  let root = rootsOf(paneId, page)[0]
  if (host) {
    const frames = rootsOf(paneId, page).filter((r) => r.host === host)
    if (frames.length !== 1)
      throw new Error(
        `Nothing was sent: files cannot be dropped into this frame from ${host} from here. Open its upload page itself with browser_navigate and upload there.`
      )
    root = frames[0]
  }
  const drag = (type: string): Promise<unknown> =>
    withTimeout(
      page.sendCommand('Input.dispatchDragEvent', {
        type,
        x: at.x,
        y: at.y,
        data: { items: [], files, dragOperationsMask: 1 }
      }),
      5000,
      'drop'
    )
  await withTimeout(root.exec(dropWatchJs(true)), 5000, 'drop')
  try {
    await drag('dragEnter')
    await drag('dragOver')
    let ready = false
    try {
      ready = !!(await root.exec(dropTakenJs))
      if (ready) {
        await stillHere()
        if ((await watch.siteAt(at.x, at.y)) !== host)
          throw new Error(
            'Nothing was sent: the page moved something from another site under the files while they were being dragged. Do not try this page again; tell the person.'
          )
      }
    } catch (err) {
      await drag('dragCancel').catch(() => {})
      throw err
    }
    if (!ready) {
      await drag('dragCancel')
      return ''
    }
    await drag('drop')
    for (let i = 0; i < 10; i++) {
      if (await root.exec(droppedJs))
        return `at ${at.x},${at.y}${root.label ? ` in the ${root.label}` : ''}`
      await new Promise((r) => setTimeout(r, 50))
    }
    const now = await watch.siteAt(at.x, at.y).catch(() => 'unknown')
    throw new Error(
      `The files were let go, but ${host ? `the frame from ${host}` : 'the page'} did not get them. ${
        now !== host && now
          ? `Something from another site (${now}) was under them and may have them. Tell the person.`
          : 'Do not count them as uploaded.'
      }`
    )
  } finally {
    await root.exec(dropWatchJs(false)).catch(() => {})
  }
}

/**
 * Scroll the page, or the scrolling box an element sits in. With an element
 * and no direction, brings that element into view.
 */
export async function scroll(
  paneId: string,
  opts: { index?: number; text?: string; direction?: string; pages?: number }
): Promise<string> {
  const page = await driver(paneId)
  let root = rootsOf(paneId, page)[0]
  const o = { ...opts }
  if (opts.index !== undefined) {
    const seg = segmentFor(paneId, page, opts.index)
    root = seg.root
    o.index = seg.local
  }
  if (opts.index === undefined && !opts.text && !opts.direction) o.direction = 'down'
  const res = (await withTimeout(root.exec(scrollJs(o)), 8000, 'scroll')) as {
    error?: string
    y: number
    height: number
    viewport: number
    atTop: boolean
    atBottom: boolean
  }
  if (res.error) throw new Error(describeTarget(opts))
  const where = res.atBottom ? ' (the bottom)' : res.atTop ? ' (the top)' : ''
  return `scrolled to ${res.y} of ${Math.max(0, res.height - res.viewport)}${where}. Call browser_read_page to see what is on screen now.`
}

/** Back, forward, or load the page again — the three buttons beside the address. */
export async function history(
  paneId: string,
  action: 'back' | 'forward' | 'reload'
): Promise<string> {
  return withoutStealingFocus(async () => {
    const page = await driver(paneId)
    const before = await page.getURL()
    markAgentLoad(paneId)
    await page.executeJavaScript(action === 'reload' ? 'location.reload()' : `history.${action}()`)
    // Give the navigation a moment to start, then wait for the page it lands on.
    const until = Date.now() + 10_000
    await new Promise((r) => setTimeout(r, 250))
    while (Date.now() < until) {
      const ready = await page.executeJavaScript('document.readyState').catch(() => 'loading')
      if (ready === 'complete') break
      await new Promise((r) => setTimeout(r, 150))
    }
    segments.delete(paneId)
    const after = await page.getURL()
    const stayed = action !== 'reload' && after === before
    return withDialogs(
      paneId,
      stayed ? `Still at ${after} — there is nothing to go ${action} to.` : `Now at ${after}`
    )
  }, paneId)
}

/**
 * A pane whose Return is looked at first (Ship check, main/ship-check.ts): `before` runs after the key went down and
 * before its character, reads what is in focus then, and throws to stop it; false: the key is done already. `after`
 * throws when the page moved the focus in the last moment and nothing was pressed. Without one nothing changes.
 */
export interface ReturnGuard {
  before: (key: string) => Promise<boolean>
  after: () => Promise<void>
}
const returnGuards = new Map<string, ReturnGuard>()
export const guardReturn = (paneId: string, guard: ReturnGuard | null): void =>
  void (guard ? returnGuards.set(paneId, guard) : returnGuards.delete(paneId))

export async function typeText(paneId: string, text: string): Promise<string> {
  return withoutStealingFocus(async () => {
    const page = await driver(paneId)
    agentInputAt.set(paneId, Date.now())
    for (const char of text) {
      const guard = /[\r\n]/.test(char) ? returnGuards.get(paneId) : undefined
      if (guard && !(await guard.before('Enter'))) continue
      await page.sendCommand('Input.dispatchKeyEvent', { type: 'char', text: char })
      await guard?.after()
    }
    return withDialogs(paneId, `typed ${text.length} characters`, 0)
  }, paneId)
}

export async function pressKey(paneId: string, key: string): Promise<string> {
  return withoutStealingFocus(() => pressKeyInner(paneId, key), paneId)
}

async function pressKeyInner(paneId: string, key: string): Promise<string> {
  const page = await driver(paneId)
  const codes: Record<string, { keyCode: number; code: string }> = {
    Enter: { keyCode: 13, code: 'Enter' },
    Tab: { keyCode: 9, code: 'Tab' },
    Escape: { keyCode: 27, code: 'Escape' },
    Backspace: { keyCode: 8, code: 'Backspace' },
    ArrowDown: { keyCode: 40, code: 'ArrowDown' },
    ArrowUp: { keyCode: 38, code: 'ArrowUp' },
    ArrowLeft: { keyCode: 37, code: 'ArrowLeft' },
    ArrowRight: { keyCode: 39, code: 'ArrowRight' },
    Delete: { keyCode: 46, code: 'Delete' },
    Home: { keyCode: 36, code: 'Home' },
    End: { keyCode: 35, code: 'End' },
    PageUp: { keyCode: 33, code: 'PageUp' },
    PageDown: { keyCode: 34, code: 'PageDown' },
    Space: { keyCode: 32, code: 'Space' }
  }
  const k = codes[key]
  if (!k) throw new Error(`Unsupported key "${key}" (supported: ${Object.keys(codes).join(', ')})`)
  // These two carry a character. A page acts on it, not on the key alone: without it Return in a field never sent the
  // form, and Return on a button never pressed it.
  const char = key === 'Space' ? ' ' : key === 'Enter' ? '\r' : ''
  const name = key === 'Space' ? ' ' : key
  const guard = char ? returnGuards.get(paneId) : undefined
  // Those two press the button in focus.
  if (char) await holdFileWindows(paneId, page)
  await asAgent(
    paneId,
    () =>
      page.sendCommand('Input.dispatchKeyEvent', {
        // With a guard the key goes alone, and its character only after the guard looked.
        type: char && !guard ? 'keyDown' : 'rawKeyDown',
        windowsVirtualKeyCode: k.keyCode,
        code: k.code,
        key: name,
        ...(char && !guard ? { text: char, unmodifiedText: char } : {})
      }),
    'keydown'
  )
  try {
    // Its character, which presses what is in focus, only once that was looked at after the key went down.
    if (guard && (await guard.before(key)))
      await page.sendCommand('Input.dispatchKeyEvent', { type: 'char', text: char })
  } finally {
    await asAgent(
      paneId,
      () =>
        page.sendCommand('Input.dispatchKeyEvent', {
          type: 'keyUp',
          windowsVirtualKeyCode: k.keyCode,
          code: k.code,
          key: name
        }),
      'keyup'
    )
  }
  await guard?.after()
  return withDialogs(paneId, `pressed ${key}`)
}

export function consoleLogs(paneId: string): ConsoleEntry[] {
  assertNotSealed(paneId, {})
  // An external tab records from the moment it's opened (see driver()).
  if (!externalBrowserForPane(paneId)) ensureDebugger(paneId)
  const buf = consoleBuffers.get(paneId) ?? []
  return [
    ...buf.filter((e) => e.level === 'error'),
    ...buf.filter((e) => e.level !== 'error')
  ].slice(0, 50)
}

export async function evaluate(paneId: string, expression: string): Promise<string> {
  const page = await driver(paneId)
  const result = await withTimeout(
    page.executeJavaScript(
      `(() => { try { return JSON.stringify((function(){ return (${expression}); })()); } catch (e) { return 'ERROR: ' + e.message; } })()`
    ),
    10000,
    'evaluate'
  )
  const said = typeof result === 'string' ? result : JSON.stringify(result)
  return withDialogs(paneId, said && withoutOwnLogin(said, fullAddress(paneId)), 0)
}

/** The page's address as the browser has it, a typed name and password included. Never goes out. */
function fullAddress(paneId: string): string {
  return externalBrowserForPane(paneId)
    ? (existingExternalPage(paneId)?.fullURL ?? '')
    : (getPaneWebContents(paneId)?.getURL() ?? '')
}

export function network(paneId: string): NetEntry[] {
  assertNotSealed(paneId, {})
  if (!externalBrowserForPane(paneId)) ensureDebugger(paneId)
  const buf = netBuffers.get(paneId) ?? []
  // Failed and error-status requests first — that's what a debugging agent wants.
  const bad = buf.filter((e) => e.failed || (e.status && e.status >= 400))
  const ok = buf.filter((e) => !e.failed && (!e.status || e.status < 400))
  return [...bad, ...ok].slice(0, 50)
}

export async function waitFor(paneId: string, text: string, timeoutMs: number): Promise<string> {
  // It only waits: what the person clicks meanwhile is theirs.
  const page = await driver(paneId, { looks: true })
  const deadline = Date.now() + Math.min(timeoutMs, 15000)
  const needle = JSON.stringify(text)
  while (Date.now() < deadline) {
    const found = (await page.executeJavaScript(
      `(document.body?.innerText || '').toLowerCase().includes(${needle}.toLowerCase())`
    )) as boolean
    if (found) return `"${text}" is on the page`
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for "${text}"`)
}

/**
 * browser_set_viewport for a project browsing in the user's real browser: that
 * tab has no pane around it to resize, so Chrome's own phone emulation does it
 * (390×844, touch, mobile layout). Returns false for the built-in pane, whose
 * device buttons the caller switches instead.
 */
export async function setExternalViewport(
  paneId: string,
  viewport: 'mobile' | 'desktop' | 'both' | 'fit'
): Promise<boolean> {
  if (!externalBrowserForPane(paneId)) return false
  const page = await driver(paneId)
  if (viewport === 'mobile') {
    await page.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 3,
      mobile: true
    })
    await page.sendCommand('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 5
    })
  } else {
    await page.sendCommand('Emulation.clearDeviceMetricsOverride')
    await page.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false })
  }
  return true
}

/**
 * The page the sign-in engine (login-fill.ts) works on: this pane's page, in the
 * built-in browser or the person's own, past the seal. Only logins.ts calls it.
 */
export async function loginPage(paneId: string): Promise<{
  url(): Promise<string>
  run(js: string): Promise<unknown>
  insertText(text: string): Promise<void>
  pressEnter(): Promise<void>
  load(url: string): Promise<void>
  clearCache(origins: string[]): Promise<void>
  devtoolsOpen(): Promise<boolean>
  /** The folders this browser keeps site storage under (login-disk.ts reads them). */
  storageRoots(): string[]
  /** Have the built-in browser write its storage to disk now (the person's browser does it by itself). */
  flushStorage(): Promise<void>
}> {
  const opts: Quiet = { internal: true }
  const page = await driver(paneId, opts)
  return {
    url: () => page.getURL(),
    run: (js) => withTimeout(page.executeJavaScript(js), 10_000, 'sign-in step'),
    insertText: async (text) => {
      await page.sendCommand('Input.insertText', { text })
    },
    pressEnter: async () => {
      const k = { windowsVirtualKeyCode: 13, code: 'Enter', key: 'Enter' }
      await page.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...k })
      await page.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...k })
    },
    // Windows this page opened are closed before and after the fresh load: one
    // holding `opener` could read the fields as they are filled.
    load: async (url) => {
      await closeOpenedBy(paneId)
      await withoutStealingFocus(() =>
        withTimeout(
          page.loadURL(url).catch(() => {}), // a redirect aborts the load; the origin is checked after
          25_000,
          'loading the sign-in page'
        )
      )
      await closeOpenedBy(paneId)
    },
    clearCache: (origins) => clearSiteCache(paneId, origins),
    devtoolsOpen: async () => {
      if (externalBrowserForPane(paneId)) {
        const ext = existingExternalPage(paneId)
        return ext ? ext.devtoolsOpen() : true
      }
      const contents = getPaneWebContents(paneId)
      return !contents || contents.isDevToolsOpened()
    },
    storageRoots: () => {
      const ext = externalBrowserForPane(paneId)
      if (ext) return [profileDir(ext)]
      const p = getPaneWebContents(paneId)?.session.storagePath
      return p ? [p] : []
    },
    flushStorage: async () => {
      if (externalBrowserForPane(paneId)) return
      getPaneWebContents(paneId)?.session.flushStorageData()
    }
  }
}

/**
 * Drop a site's responses from the browser's disk cache. A careless site can put
 * a password in an address (`/track?p=…`) or echo it in a page, and the cache
 * keeps both in files an agent's shell can read. Built-in pane: that origin
 * only. The person's own browser (CDP): its whole cache, the only way there.
 */
export async function clearSiteCache(paneId: string, origins: string[]): Promise<void> {
  try {
    if (externalBrowserForPane(paneId)) {
      const page = await driver(paneId, { internal: true })
      await page.sendCommand('Network.clearBrowserCache')
      return
    }
    const contents = getPaneWebContents(paneId)
    if (contents) await contents.session.clearData({ dataTypes: ['cache'], origins })
  } catch {
    // a pane that went away has nothing left to clear
  }
}

/**
 * Close every window the pane's page opened (a sign-in popup, a window.open),
 * and whatever those opened in turn. A window with `opener` on the same site can
 * read the page; a timer an agent planted in one survives the page's own reload.
 */
export async function closeOpenedBy(paneId: string): Promise<number> {
  if (externalBrowserForPane(paneId)) {
    const page = existingExternalPage(paneId)
    return page ? page.closeOpened().catch(() => 0) : 0
  }
  const root = getPaneWebContents(paneId)
  if (!root) return 0
  const chain = new Set<WebContents>([root])
  let grew = true
  while (grew) {
    grew = false
    for (const c of allWebContents.getAllWebContents()) {
      if (chain.has(c) || c.isDestroyed()) continue
      let owner: WebContents | null | undefined = null
      try {
        const op = c.opener
        owner = op ? allWebContents.fromFrame(op) : null
      } catch {
        owner = null
      }
      if (owner && chain.has(owner)) {
        chain.add(c)
        grew = true
      }
    }
  }
  chain.delete(root)
  for (const c of chain) {
    const w = BrowserWindow.fromWebContents(c)
    if (w && !w.isDestroyed()) w.destroy()
    else if (!c.isDestroyed()) c.close()
  }
  return chain.size
}
