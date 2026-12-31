import { createHash, randomUUID } from 'node:crypto'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import {
  APP_FILE,
  carriesCode,
  CODE_IN_COMMAND,
  fillCommand,
  MAC_LIMITS,
  NOT_FOR_RECEIVED,
  readInputs,
  readRequest,
  shownCommand,
  type MacAnswer,
  type MacAsk,
  type MacAskHelper,
  type MacConnected,
  type MacEvent,
  type MacHelper,
  type MacState,
  type MacView,
  type MacWhy
} from '../shared/user-app-mac'
import { visible } from '../shared/keys'
import { cardText } from './guardrail'
import { aroundFull, fenced, fenceEnv, fenceHolds, fenceProfile, lookAtFolder, runtimeFor, type Folder } from './app-fence'
import { runHelper, runsOf, stopRuns, type Ran } from './app-mac-run'
import { copyApp, dropCopies, dropCopy, namedBy, sameCopy, sameOutside, type Copied } from './app-mac-copy'
import { AppMacStore, type AppGrant } from './app-mac-store'
import { userShellPath } from './claude-cli'
import { findProgram } from './key-run'
import { appGens, cipher } from './logins'
import { getDb } from './store'
import { RESERVED_NAME, reservedName } from '../shared/user-apps'
import { appRow, type AppRow } from './user-apps-store'
import { appPaths, readSourceFile, type AppPaths } from './user-app-files'

/**
 * An app the person's agent made may use this Mac, within limits (shared/user-app-mac.ts is what it
 * may ask). The way of one call, and nothing skips a step:
 *
 *   the page names a helper and fills its blanks (`superagent.mac.run`, known by its view)
 *   → the app is `made`, never `received`; the request is read from its files now
 *   → its mark is the one the person said yes to, else a question, and only right after a real press
 *   → fenced: the very bytes that were marked run in the macOS fence (app-fence.ts), folder looked at again
 *   → full: a question every time with the exact command. The app's files are copied into a private folder
 *     when it opens; the card is written from that copy and the command runs in it (app-mac-copy.ts)
 *   → what came out goes to the page as text, and a line without contents into the app's list.
 *
 * The yes is given in Superagent's own window (AppMac.tsx), which an agent that works the Mac cannot
 * press (lib/agent-guard.ts). No tool of any agent, no message of the page and no phone answers it.
 */
let theStore: AppMacStore | null = null
const store = (): AppMacStore =>
  (theStore ??= new AppMacStore(join(app.getPath('userData'), 'apps-allowed.vault'), cipher, appGens(), () => tell()))
const pathsOf = (id: string): AppPaths => appPaths(join(app.getPath('userData'), 'apps'), id)
const ours = (): string[] => [app.getPath('userData')]
/** Where the private copies are that commands run from. Never in an app's own folder. */
const copiesRoot = (): string => join(app.getPath('userData'), 'apps-running')
const realOr = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}
/** In a question it stands between quotes, so it cannot end them. */
const shownName = (n: string): string => visible(n).replace(/["“”„«»]/g, "'")
const sha = (x: string | Buffer): string => createHash('sha256').update(x).digest('hex')
const tell = (): void => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('user-apps:mac-changed')
  changed()
}
/** The list of apps carries the button's state (user-apps.ts hands in its own way to say so). */
let changed: () => void = () => undefined
/** Connected or disconnected from above the app: its page looks again. */
let reloadPage: (id: string) => void = () => undefined
export function onMacChanged(cb: () => void, reload: (id: string) => void): void {
  changed = cb
  reloadPage = reload
}

/* ---------- the request, as it is on the disk now ---------- */

interface Request {
  helpers: MacHelper[]
  /** Each fenced helper's script, the bytes that count and run. */
  scripts: Map<string, string>
  mark: string
}
type Found = { ok: true; request: Request | null } | { ok: false; why: string }

function requestOf(id: string): Found {
  const dir = pathsOf(id).files
  const file = readSourceFile(dir, APP_FILE, MAC_LIMITS.appFile)
  // None is fine; one that is a link or too big is not.
  if (!file.ok) return file.why === 'big' ? { ok: false, why: `${APP_FILE} is too big.` } : { ok: true, request: null }
  const read = readRequest(file.body.toString('utf8'))
  if (!read.ok) return read
  if (!read.helpers.length) return { ok: true, request: null }
  const scripts = new Map<string, string>()
  for (const h of read.helpers) {
    if (h.kind !== 'fenced') continue
    const s = readSourceFile(dir, h.run, MAC_LIMITS.script)
    if (!s.ok) return { ok: false, why: `The file ${h.run} of helper "${h.name}" ${s.why === 'big' ? 'is too big (128 KB at most)' : 'is missing, or is a link'}.` }
    const text = s.body.toString('utf8')
    // What is on the card is what runs: no other bytes than the text says, and none that cut it short.
    if (!Buffer.from(text, 'utf8').equals(s.body) || text.includes('\0')) return { ok: false, why: `${h.run} is not plain text.` }
    scripts.set(h.name, text)
  }
  const mark = sha(
    JSON.stringify([
      'v1',
      read.helpers.map((h) => [h.name, h.kind, h.why, h.gives, Object.entries(h.inputs), h.kind === 'fenced' ? [h.run, sha(scripts.get(h.name)!)] : h.command]),
      MAC_LIMITS.fencedMs,
      MAC_LIMITS.output
    ])
  )
  return { ok: true, request: { helpers: read.helpers, scripts, mark } }
}

/** An app only the person's own agent wrote. Everything else gets nothing, asked or not. */
const mayAsk = (id: string): AppRow | null => {
  const a = appRow(getDb(), id)
  return a?.origin === 'made' ? a : null
}

const NOT_HERE = 'Agents of your own can use your files and commands on a Mac only, not on this computer.'
const here = (): boolean => process.platform === 'darwin'

/** For its button and the Apps page. Null: it asks for nothing. */
export function macState(id: string, origin: string): MacState | undefined {
  if (origin !== 'made') return undefined
  const r = requestOf(id)
  if (!here()) return r.ok && !r.request ? undefined : { helpers: r.ok ? r.request!.helpers.length : 0, on: false, changed: false, notHere: true, problem: NOT_HERE }
  const g = store().grant(id)
  if (store().unsaved(id)) return { helpers: r.ok && r.request ? r.request.helpers.length : 0, on: false, changed: false, unsaved: true }
  if (!r.ok) return { helpers: 0, on: false, changed: false, problem: r.why }
  if (!r.request) return g ? { helpers: 0, on: false, changed: true } : undefined
  return { helpers: r.request.helpers.length, on: g?.mark === r.request.mark, changed: !!g && g.mark !== r.request.mark }
}

/**
 * Its page may run only what stands in its own files (no script in the page's text): what a helper
 * read may hold anything, and must not become code. Kept once it was connected: it may have kept some of it.
 */
export function strictPage(id: string): boolean {
  try {
    const a = appRow(getDb(), id)
    if (!a) return true
    if (a.origin !== 'made') return false
    const r = requestOf(id)
    return !r.ok || !!r.request || store().everAllowed(id)
  } catch (e) {
    // Its page is waiting for this answer: it opens, with the stricter policy.
    console.error('[user-apps] what this app asks for could not be looked up', id, String(e))
    return true
  }
}
/** It asks for the Mac or once had it: what it says is a stranger's text (user-apps-tools.ts). */
export const readsTheMac = strictPage

/* ---------- questions ---------- */

type Yes = { yes: true; folder: Folder | null } | { yes: false }
interface Open {
  ask: MacAsk
  /** What the yes is for, when it is the request itself. */
  request: Request
  folder: Folder | null
  at: number
  window: BrowserWindow
  settle: (y: Yes) => void
}
let open: Open | null = null
/** A press that was already on its way must not land on a button that was just drawn. */
const SETTLE_MS = 500

function show(o: Omit<Open, 'at' | 'settle'>): Promise<Yes> {
  return new Promise((settle) => {
    open = { ...o, at: Date.now(), settle }
    o.window.webContents.send('user-apps:mac-ask', o.ask)
  })
}
function close(y: Yes): void {
  const o = open
  open = null
  if (!o) return
  if (!o.window.isDestroyed()) o.window.webContents.send('user-apps:mac-ask', null)
  o.settle(y)
}
const folderShown = (f: Folder): { name: string; path: string } => ({
  name: visible(basename(f.path) || f.path),
  path: visible(f.path.startsWith(`${homedir()}/`) ? `~${f.path.slice(homedir().length)}` : f.path)
})
const helpersShown = (r: Request): MacAskHelper[] =>
  r.helpers.map((h) => ({
    name: h.name,
    kind: h.kind,
    why: h.why,
    code: h.kind === 'full' ? shownCommand(h.command) : cardText('', r.scripts.get(h.name)!)
  }))

/** "Let … use these on your Mac?" True once it stands in the store. */
async function connect(a: AppRow, request: Request, window: BrowserWindow): Promise<boolean> {
  const needsFolder = request.helpers.some((h) => h.kind === 'fenced')
  const was = store().grant(a.id)
  // The folder of a request that changed is offered again, if it is still that folder.
  const again = was?.folder ? lookAtFolder(was.folder.path, ours()) : null
  const folder = again?.ok && again.folder.id === was!.folder!.id ? again.folder : null
  const y = await show({
    window,
    request,
    folder,
    ask: {
      token: randomUUID(),
      appId: a.id,
      appName: shownName(a.name),
      kind: 'connect',
      changed: !!was,
      helpers: helpersShown(request),
      folder: folder && folderShown(folder),
      needsFolder
    }
  })
  if (!y.yes) {
    note(a.id, 'Asked to use this Mac', 'You said no')
    return false
  }
  // The files may have changed while the question stood there: the yes is for what it showed.
  const now = requestOf(a.id)
  if (!mayAsk(a.id) || !now.ok || now.request?.mark !== request.mark) return false
  if (!store().allow(a.id, { mark: request.mark, folder: y.folder, at: Date.now() })) return false
  note(a.id, y.folder ? `May read the folder ${folderShown(y.folder).name}` : 'May ask to run commands', 'Connected')
  return true
}

/* ---------- what it did ---------- */

const note = (id: string, what: string, outcome: MacEvent['outcome'], detail?: string): void => {
  store().did(id, { at: Date.now(), what, outcome, ...(detail ? { detail: detail.slice(0, 200) } : {}) })
  tell()
}

/* ---------- one call ---------- */

/** The page that calls, as main knows it. */
export interface Caller {
  id: string
  /** The window it is on screen in, or null. */
  window: () => BrowserWindow | null
  /** When the person last pressed something in it: a real press, not one a script made. */
  pressedAt: () => number
  /** It was loaded with the policy that keeps text from becoming code. */
  strict: () => boolean
  reload: () => void
}
const PRESS_MS = 5000
/** After a no, the same helper does not ask again for a moment. */
const QUIET_MS = 3000
const refusedAt = new Map<string, number>()
/** Presses up to here open nothing more: one press, one question, and none from before a Disconnect. */
const usedUp = new Map<string, number>()

const no = (code: MacWhy, why: string): MacAnswer => ({ ok: false, code, why })
const NOT_CONNECTED = 'The person has not connected this agent yet. Show a button that calls this again when they press it.'

export async function callHelper(c: Caller, name: unknown, inputs: unknown): Promise<MacAnswer> {
  const a = mayAsk(c.id)
  if (!a) return no('refused', NOT_FOR_RECEIVED)
  if (!here()) return no('not-here', 'Helpers run on a Mac only.')
  if (reservedName(a.name)) return no('refused', RESERVED_NAME)
  if (!c.strict()) {
    c.reload()
    return no('not-connected', 'The page is loaded again first.')
  }
  const found = requestOf(a.id)
  if (!found.ok) return no('bad-call', found.why)
  const request = found.request
  const h = request?.helpers.find((x) => x.name === name)
  if (!request || !h) return no('bad-call', `${APP_FILE} has no helper called "${String(name).slice(0, 40)}".`)
  const filled = readInputs(h, inputs)
  if (!filled.ok) return no('bad-call', filled.why)
  if (runsOf(a.id) + (starting.get(a.id) ?? 0) >= MAC_LIMITS.running) return no('busy', `At most ${MAC_LIMITS.running} helpers run at once.`)

  let g = store().grant(a.id)
  /** The window the person said yes in a moment ago: that is their press for what follows. */
  let yesIn: BrowserWindow | undefined
  if (g?.mark !== request.mark) {
    // Only commands: each is asked for by itself anyway, and that yes connects it.
    if (h.kind === 'full' && !request.helpers.some((x) => x.kind === 'fenced')) g = null
    else {
      const w = mayShow(c, `${a.id}:connect`)
      if ('ok' in w) return w
      if (!(await connect(a, request, w))) {
        refusedAt.set(`${a.id}:connect`, Date.now())
        return no('refused', 'The person did not connect this agent.')
      }
      yesIn = w
      g = store().grant(a.id)
      if (g?.mark !== request.mark) return no('stopped', 'Disconnected.')
    }
  }
  return h.kind === 'fenced' ? runFenced(a, request, h.name, filled.values, h.gives === 'json') : runFull(yesIn ?? mayShow(c, `${a.id}:${h.name}`), a, request, h.name, filled.values, h.gives === 'json')
}

/** Being got ready, not in a group yet. */
const starting = new Map<string, number>()
async function counted<T>(id: string, f: () => Promise<T>): Promise<T> {
  starting.set(id, (starting.get(id) ?? 0) + 1)
  try {
    return await f()
  } finally {
    starting.set(id, starting.get(id)! - 1)
  }
}
/** How often an app was disconnected: a run that began before the last time does not start any more. */
const turns = new Map<string, number>()

function mayShow(c: Caller, key: string): BrowserWindow | MacAnswer {
  const w = c.window()
  if (!w) return no('not-connected', 'Its page is not on screen, so nobody could be asked.')
  if (open) return no('busy', 'A question is open already.')
  const at = c.pressedAt()
  if (Date.now() - at > PRESS_MS || at <= (usedUp.get(c.id) ?? 0)) return no('not-connected', NOT_CONNECTED)
  if (Date.now() - (refusedAt.get(key) ?? 0) < QUIET_MS) return no('refused', 'The person just said no.')
  usedUp.set(c.id, Date.now())
  return w
}

function answerOf(r: Ran, json: boolean): MacAnswer {
  if (r.failed) return no('failed', 'It could not be started.')
  if (r.ended === 'time') return no('stopped', 'It took too long and was ended.')
  if (r.ended === 'output') return no('stopped', 'It gave back more than 2 MB and was ended.')
  if (r.ended === 'memory') return no('stopped', 'It used more than 1 GB of memory and was ended.')
  if (r.ended || r.code === null) return no('stopped', 'It was ended.')
  if (r.code !== 0) return no('failed', `It ended with ${r.code}. ${r.err.slice(-600)}`.trim())
  if (json)
    try {
      JSON.parse(r.out)
    } catch {
      return no('failed', 'It did not give back JSON.')
    }
  return { ok: true, text: r.out, json }
}
const outcomeOf = (r: Ran): MacEvent['outcome'] => (r.failed || (r.code !== null && r.code !== 0) ? 'Failed' : r.code === null ? 'Stopped' : 'Allowed')

async function runFenced(a: AppRow, request: Request, name: string, values: Record<string, string>, json: boolean): Promise<MacAnswer> {
  const turn = turns.get(a.id) ?? 0
  return counted(a.id, async () => {
    if (!(await fenceHolds())) {
      note(a.id, 'Tried to read its folder', 'Blocked', 'macOS did not set up the fence')
      return no('failed', 'macOS could not set up the fence for this helper, so it did not run.')
    }
    const g = store().grant(a.id)
    if ((turns.get(a.id) ?? 0) !== turn || g?.mark !== request.mark || !g.folder) return no('stopped', 'Disconnected.')
    const now = lookAtFolder(g.folder.path, ours())
    const shown = folderShown(g.folder)
    if (!now.ok || now.folder.path !== g.folder.path || now.folder.id !== g.folder.id) {
      note(a.id, `Tried to read the folder ${shown.name}`, 'Blocked', 'It is not there any more, or another folder is in its place')
      return no('failed', 'The folder it may read is gone or was replaced. Disconnect the agent above its page and choose the folder again.')
    }
    const script = request.scripts.get(name)!
    const helper = request.helpers.find((h) => h.name === name)! as Extract<MacHelper, { kind: 'fenced' }>
    const rt = runtimeFor(helper.run)
    if ('why' in rt) return no('failed', rt.why)
    let argv: string[]
    try {
      argv = fenced(fenceProfile(now.folder.path, ours()), [...rt.argv, script])
    } catch {
      return no('failed', 'This folder cannot be fenced.')
    }
    const r = await runHelper({
      app: a.id,
      argv,
      cwd: now.folder.path,
      env: { ...fenceEnv(now.folder.path), INPUTS: JSON.stringify(values), ...Object.fromEntries(Object.entries(values).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v])) },
      ms: MAC_LIMITS.fencedMs
    }).done
    // Taken back while it ran: what it read does not reach the page any more.
    const off = (turns.get(a.id) ?? 0) !== turn
    note(a.id, `Read the folder ${shown.name}`, off ? 'Stopped' : outcomeOf(r), `with “${name}”`)
    return off ? no('stopped', 'Disconnected.') : answerOf(r, json)
  })
}

async function runFull(w: BrowserWindow | MacAnswer, a: AppRow, request: Request, name: string, values: Record<string, string>, json: boolean): Promise<MacAnswer> {
  if ('ok' in w) return w
  const h = request.helpers.find((x) => x.name === name)! as Extract<MacHelper, { kind: 'full' }>
  const filled = fillCommand(h.command, values)
  if (carriesCode(filled)) return no('bad-call', `Helper "${name}" ${CODE_IN_COMMAND}.`)
  const path = userShellPath() ?? '/usr/bin:/bin:/usr/sbin:/sbin'
  const real = pathsOf(a.id).files
  const turn = turns.get(a.id) ?? 0
  let copy: Copied
  try {
    copy = await copyApp(real, copiesRoot())
  } catch {
    return no('failed', 'The agent’s folder could not be copied to run from: at most 300 files and 5 MB, without links.')
  }
  /** The copy goes when nobody runs in it any more. */
  let kept = false
  try {
    const program = findProgram(filled[0], path, copy.dir)
    if (!program) return no('failed', `There is no program "${filled[0].slice(0, 80)}" on this Mac.`)
    const argv = [program, ...filled.slice(1)]
    const named = await namedBy(argv, !filled[0].includes('/'), copy, [real, realOr(real), ...ours().flatMap((d) => [d, realOr(d)])])
    if ('why' in named) return no('bad-call', named.why)
    const command = shownCommand([program.startsWith(`${copy.dir}/`) ? `./${program.slice(copy.dir.length + 1)}` : program, ...filled.slice(1)])
    if (open || w.isDestroyed() || (turns.get(a.id) ?? 0) !== turn) return no('busy', 'A question is open already.')
    const y = await show({
      window: w,
      request,
      folder: null,
      ask: { token: randomUUID(), appId: a.id, appName: shownName(a.name), kind: 'command', name, why: h.why, command, files: named.files, others: named.others, outside: named.outside, installed: named.installed }
    })
    if (!y.yes) {
      refusedAt.set(`${a.id}:${name}`, Date.now())
      note(a.id, 'Asked to run a command', 'You said no', command)
      return no('refused', 'The person said no.')
    }
    /** The app, its request and its connection are still what they were when it asked. */
    const still = (): boolean => {
      const now = requestOf(a.id)
      return !!mayAsk(a.id) && now.ok && now.request?.mark === request.mark && (turns.get(a.id) ?? 0) === turn
    }
    const same = (await sameCopy(copy)) && (await sameOutside(named))
    if (!same || !still()) {
      note(a.id, 'Tried to run a command', 'Blocked', `It changed after the question: ${command}`)
      return no('stopped', 'The command or a file it uses changed after the question. Ask again.')
    }
    const g = store().grant(a.id)
    if (g?.mark !== request.mark && !store().allow(a.id, { mark: request.mark, folder: null, at: Date.now() }))
      return no('failed', 'Your yes could not be kept, so nothing ran.')
    let around: string[]
    try {
      around = aroundFull(join(app.getPath('userData'), 'apps'), argv)
    } catch {
      note(a.id, 'Tried to run a command', 'Failed', command)
      return no('failed', 'macOS could not set up the fence for this command, so it did not run.')
    }
    return await counted(a.id, async () => {
      const run = runHelper({
        app: a.id,
        argv: around,
        cwd: copy.dir,
        // Superagent's own surroundings (keys of its agents among them) are not passed on.
        env: { PATH: path, HOME: homedir(), LANG: 'en_US.UTF-8', TMPDIR: app.getPath('temp'), ...(process.env.USER ? { USER: process.env.USER, LOGNAME: process.env.USER } : {}) },
        ms: MAC_LIMITS.fullMs,
        leaves: true
      })
      kept = true
      void run.gone.then(() => {
        void dropCopy(copy)
        // "Disconnect" stays above the app as long as something runs: said when the last of it is gone, which can be later than the press.
        tell()
      })
      const r = await run.done
      const off = (turns.get(a.id) ?? 0) !== turn
      const o = off ? 'Stopped' : outcomeOf(r)
      note(a.id, 'Ran a command', o === 'Allowed' ? 'You said yes' : o, command)
      const answer = off ? no('stopped', 'Disconnected.') : answerOf(r, json)
      // It wanted a fence of its own, which macOS gives nobody inside another one.
      if (!answer.ok && /sandbox_apply: Operation not permitted/.test(r.err)) answer.why += ' This program sets up a sandbox of its own, which does not work here. Use its option to go without one, such as --disable-sandbox.'
      return answer
    })
  } finally {
    if (!kept) void dropCopy(copy)
  }
}

/** What the page gets while its agent looks at it: the example the agent wrote, and nothing runs. */
export function exampleOf(id: string, name: unknown, inputs: unknown): MacAnswer {
  if (!mayAsk(id)) return no('refused', NOT_FOR_RECEIVED)
  const f = requestOf(id)
  if (!f.ok) return no('bad-call', f.why)
  const h = f.request?.helpers.find((x) => x.name === name)
  if (!h) return no('bad-call', `${APP_FILE} has no helper called "${String(name).slice(0, 40)}".`)
  const r = readInputs(h, inputs)
  if (!r.ok) return no('bad-call', r.why)
  const json = h.gives === 'json'
  return { ok: true, json, text: json ? JSON.stringify(h.example) : typeof h.example === 'string' ? h.example : '' }
}

/* ---------- taking it back ---------- */

export function disconnect(id: string): void {
  const was = store().grant(id)
  turns.set(id, (turns.get(id) ?? 0) + 1)
  usedUp.set(id, Date.now())
  store().takeBack(id)
  stopRuns(id)
  if (open?.ask.appId === id) close({ yes: false })
  if (was) note(id, 'You disconnected it', 'Disconnected')
  tell()
}
/** The app goes to the Trash. */
export function forgetMac(id: string): void {
  disconnect(id)
  store().forget(id)
}
/** Its files are swapped or its window is gone: a question about it is not answered any more. */
export function closeAsk(id?: string): void {
  if (open && (id === undefined || open.ask.appId === id)) close({ yes: false })
}

/* ---------- the window ---------- */

function viewOf(id: string): MacView | null {
  const a = mayAsk(id)
  if (!a) return null
  const r = requestOf(id)
  const g: AppGrant | null = store().grant(id)
  return {
    state: macState(id, a.origin) ?? { helpers: 0, on: false, changed: false },
    folder: g?.folder ? folderShown(g.folder) : null,
    helpers: r.ok && r.request ? helpersShown(r.request) : [],
    events: store().eventsOf(id),
    running: runsOf(id)
  }
}

export function registerUserAppMac(): void {
  /** Superagent's own window, never an app's page or a site. */
  const own = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | null => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents === e.sender)
    return w && e.senderFrame === w.webContents.mainFrame && !e.senderFrame.url.startsWith('sa-app:') ? w : null
  }
  /** The question on that window, when it is the one meant. */
  const asked = (e: Electron.IpcMainInvokeEvent, token: unknown): Open | null =>
    open && open.ask.token === token && own(e) === open.window ? open : null

  /** A window that was loaded again shows its question again. */
  ipcMain.handle('user-apps:mac-open', (e) => (open && own(e) === open.window ? open.ask : null))
  ipcMain.handle('user-apps:mac-view', (e, id: unknown) => (own(e) ? viewOf(String(id)) : null))
  ipcMain.handle('user-apps:mac-connected', (e): MacConnected[] =>
    own(e) ? store().granted().flatMap((id) => {
      const a = appRow(getDb(), id)
      const g = store().grant(id)
      return a && g ? [{ id, name: a.name, icon: a.icon, color: a.color, folder: g.folder ? folderShown(g.folder) : null, at: g.at }] : []
    }) : []
  )
  ipcMain.handle('user-apps:mac-disconnect', (e, id: unknown) => {
    if (!own(e)) return false
    disconnect(String(id))
    // What it read goes off the screen too.
    reloadPage(String(id))
    return store().unsaved(String(id))
  })
  /** "Connect…" above the app: the person asks for the question themselves. */
  ipcMain.handle('user-apps:mac-connect', async (e, id: unknown): Promise<string | null> => {
    const w = own(e)
    const a = mayAsk(String(id))
    if (!w || !a || open) return null
    if (!here()) return NOT_HERE
    if (reservedName(a.name)) return RESERVED_NAME
    const r = requestOf(a.id)
    if (!r.ok) return r.why
    if (r.request && (await connect(a, r.request, w))) reloadPage(a.id)
    tell()
    return null
  })
  ipcMain.handle('user-apps:mac-folder', async (e, token: unknown) => {
    const o = asked(e, token)
    if (!o || o.ask.kind !== 'connect') return null
    const r = await dialog.showOpenDialog(o.window, {
      title: `Choose the folder the agent “${o.ask.appName}” may read`,
      message: `The agent “${o.ask.appName}” can read everything in this folder and nothing else.`,
      buttonLabel: 'Choose',
      properties: ['openDirectory'],
      ...(o.folder ? { defaultPath: o.folder.path } : {})
    })
    if (open !== o) return null
    if (r.canceled || !r.filePaths[0]) return o.folder ? { folder: folderShown(o.folder) } : null
    const l = lookAtFolder(r.filePaths[0], ours())
    if (!l.ok) return { why: l.why }
    o.folder = l.folder
    return { folder: folderShown(l.folder) }
  })
  ipcMain.handle('user-apps:mac-answer', (e, token: unknown, yes: unknown) => {
    const o = asked(e, token)
    if (!o) return false
    if (yes !== true) return close({ yes: false }), true
    if (Date.now() - o.at < SETTLE_MS) {
      // Somebody who keeps clicking has not read it yet.
      o.at = Date.now()
      return false
    }
    if (o.ask.kind === 'connect' && o.ask.needsFolder && !o.folder) return false
    close({ yes: true, folder: o.folder })
    return true
  })
  app.on('browser-window-created', (_e, w) => {
    w.on('closed', () => {
      if (open?.window === w) close({ yes: false })
    })
  })
  // Of a Superagent that was killed.
  dropCopies(copiesRoot())
  app.on('will-quit', () => {
    stopRuns()
    dropCopies(copiesRoot())
    theStore?.tryAgain()
    theStore?.saveLog()
  })
}
