import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import {
  clock, isMeetingsApp, mayWrite, MEETING_EVENT, minutesPage, MINUTES_LISTS, SOUND_FILES, todoContext,
  type Meeting, type MeetingEvent, type MeetingsState, type MinutesAgent, type MinutesItem, type MinutesList
} from '../../shared/meetings'
import { detectEnvironment, type EnvStatus } from '../environment'
import { callMail, mailConnected } from '../mail'
import { allProjects } from '../dot-projects'
import { micAccess } from '../mic'
import { addCard, announceBoard, createChat, getDb, getWorkspace, kvGet, kvSet, markPendingBranch } from '../store'
import { appPaths } from '../user-app-files'
import { allAppRows, appRow } from '../user-apps-store'
import { broadcastToWindows } from '../util'
import { askBare } from './agent'
import { Meetings } from './engine'
import { forgetOld, readOld } from './old'
import { signOff, signOn } from './sign'
import { speechLangs } from './speech'
import { MeetingStore, soundThere } from './store'

/**
 * Meetings, the app of ours that Superagent draws itself (components/meetings/). The microphone is the
 * window's, opened by the person's own press there; here is everything after it. No agent tool, no
 * page, no routine and nothing of the phone reaches these calls: only the app's own window does.
 */
const root = (): string => join(app.getPath('userData'), 'apps')
const pathsOf = (appId: string): ReturnType<typeof appPaths> => appPaths(root(), appId)

function helper(name: string): string | null {
  if (process.platform !== 'darwin') return null
  // A test's stand-in for the call's sound: never macOS's own question.
  const test = !app.isPackaged && name === 'callsound' ? process.env.COVE_E2E_CALLSOUND : undefined
  if (!app.isPackaged && process.env.COVE_USER_DATA && name === 'callsound') return test ?? null
  const all = app.isPackaged ? [join(process.resourcesPath, name)] : [join(__dirname, '../../native', name), join(process.cwd(), 'native', name)]
  return all.find((p) => existsSync(p)) ?? null
}

type Langs = { supported: string[]; installed: string[] } | null
let langs: Promise<Langs> | undefined
const speech = async (): Promise<{ bin: string; langs: NonNullable<Langs> } | null> => {
  const bin = helper('dictate')
  if (!bin || (!app.isPackaged && process.env.COVE_E2E_MEETINGS_ENGINE === 'whisper')) return null
  langs ??= speechLangs(bin)
  const l = await langs
  if (!l) langs = undefined
  return l?.supported.length ? { bin, langs: l } : null
}
const macVersion = (): number[] => process.getSystemVersion().split('.').map(Number)
const canCall = (): string | null => {
  const [a, b] = process.platform === 'darwin' ? macVersion() : [0, 0]
  return a > 14 || (a === 14 && b >= 2) ? helper('callsound') : null
}

const NAMES: Record<MinutesAgent, string> = { claude: 'Claude', codex: 'Codex' }
let env: { at: number; is: Promise<EnvStatus | null> } | undefined
async function agents(fresh = false): Promise<MeetingsState['agents']> {
  if (!env || fresh || Date.now() - env.at > 60_000) env = { at: Date.now(), is: detectEnvironment().catch(() => null) }
  const e = await env.is
  return (['claude', 'codex'] as const).map((id) => ({ id, name: NAMES[id], ready: !!e?.[id]?.installed && !!e[id].loggedIn }))
}
/** The one the person picked here, else their usual agent, else whichever is signed in. */
let usual: MinutesAgent = 'claude'
async function agent(fresh = false): Promise<MinutesAgent | null> {
  const all = await agents(fresh)
  const ready = (id: unknown): boolean => all.some((a) => a.id === id && a.ready)
  const picked = kvGet('meetings.agent')
  return ready(picked) ? (picked as MinutesAgent) : ready(usual) ? usual : (all.find((a) => a.ready)?.id ?? null)
}

const engines = new Map<string, Promise<Meetings>>()
const running = new Map<string, Meetings>()
/** On its way to the Trash: a look at one meanwhile must not start another, which nobody would close. */
const leaving = new Set<string>()
function engine(appId: string): Promise<Meetings> {
  const row = appRow(getDb(), appId)
  if (!row || !isMeetingsApp(row)) throw new Error('Meetings is not there any more.')
  if (leaving.has(appId)) throw new Error('Meetings is on its way to the Trash.')
  let e = engines.get(appId)
  if (!e) {
    e = (async () => {
      const s = await speech()
      const p = pathsOf(appId)
      const store = new MeetingStore(join(p.dir, 'meetings'))
      try {
        readOld(p, store)
      } catch (err) {
        console.error('[meetings] could not read the old notes', err)
      }
      const tell = (ev: MeetingEvent): void => {
        broadcastToWindows(MEETING_EVENT, { app: appId, ...ev })
        // Whatever ended it (Stop, the menu bar, a full disk), the sign goes with it.
        if (signed && !recording()) {
          signed = false
          signOff(BrowserWindow.getAllWindows()[0])
        }
      }
      const m = new Meetings(store, {
        speech: s?.bin ?? null,
        callSound: canCall(),
        afconvert: process.platform === 'darwin' ? '/usr/bin/afconvert' : undefined,
        tell,
        ask: async (prompt, signal, soFar, told) => {
          const now = async (fresh: boolean): Promise<MinutesAgent | null> => mayWrite(told, await agent(fresh), await agents())
          const a = (await now(false)) ?? (await now(true))
          // Never the other company by itself: the person was told whose agent gets the words.
          if (!a && told) return { ok: false, fix: 'agent', why: `${NAMES[told]} is not signed in, so the minutes are not written yet. Your recording and its words are safe.` }
          if (!a) return { ok: false, fix: 'agent', why: 'No agent is signed in to write the minutes. Your recording and its words are safe.' }
          return askBare(a, prompt, signal, soFar)
        }
      })
      running.set(appId, m)
      return m
    })()
    engines.set(appId, e)
    e.catch(() => engines.delete(appId))
  }
  return e
}
let signed = false
const recording = (): { m: Meetings; id: string } | null => {
  for (const m of running.values()) if (m.recording) return { m, id: m.recording }
  return null
}

/** The app is about to go to the Trash with everything in it. Then `meetingsBack`, if it could not, or `meetingsLeft`. */
export async function meetingsGone(appId: string): Promise<void> {
  leaving.add(appId)
  const m = await engines.get(appId)?.catch(() => null)
  if (!m) return
  // Tells the window, which closes the microphone.
  m.close()
  signOff()
  signed = false
}
/** It is in the Trash. */
export function meetingsLeft(appId: string): void {
  leaving.delete(appId)
  running.delete(appId)
  engines.delete(appId)
}
/** It could not go to the Trash after all: what was being recorded is gone on with. */
export function meetingsBack(appId: string): void {
  leaving.delete(appId)
  const row = appRow(getDb(), appId)
  // The same one again: a file chooser that was open all the while still leads to it.
  if (row && isMeetingsApp(row)) void engine(appId).then((m) => m.reopen()).catch((e) => console.error('[meetings]', e))
}
export const recordingIn = (appId: string): boolean => !!running.get(appId)?.recording

/** Who the page last said gets the words. */
let shown: MinutesAgent | null = null

export function registerMeetings(appWindow: () => BrowserWindow | null): void {
  /** Only Superagent's own window, its own page and not something framed in it. */
  const own = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow => {
    const w = appWindow()
    if (!w || e.sender !== w.webContents || e.senderFrame !== w.webContents.mainFrame) throw new Error('Not from here')
    return w
  }
  const on = <A extends unknown[], R>(name: string, f: (m: Meetings, win: BrowserWindow, ...a: A) => R): void =>
    ipcMain.handle(`meetings:${name}`, async (e, appId: unknown, ...a: unknown[]) => {
      const win = own(e)
      return f(await engine(String(appId)), win, ...(a as A))
    })

  on('state', async (m, _w, preferred: unknown): Promise<MeetingsState> => {
    if (preferred === 'claude' || preferred === 'codex') usual = preferred
    const [s, all, a] = await Promise.all([speech(), agents(), agent()])
    const name = new Intl.DisplayNames(['en'], { type: 'language' })
    const have = new Set((s?.langs.installed ?? ['en-US']).map((l) => l.split('-')[0]))
    const list = (s?.langs.supported ?? ['en-US']).map((id) => ({ id, name: name.of(id) ?? id, ready: have.has(id.split('-')[0]) }))
    shown = a
    list.sort((x, y) => Number(y.ready) - Number(x.ready) || x.name.localeCompare(y.name))
    const wish = [kvGet('meetings.lang'), ...app.getPreferredSystemLanguages()].filter((x): x is string => !!x)
    const fit = wish.map((w) => list.find((l) => l.id === w) ?? list.find((l) => l.id.split('-')[0] === w.split('-')[0])).find(Boolean)
    return {
      rows: m.rows(), todos: m.store.openTodos(), recording: m.recording,
      engine: s ? 'apple' : 'whisper',
      call: { can: !!canCall(), on: !!canCall() && kvGet('meetings.call') === '1' },
      langs: list, lang: fit?.id ?? list.find((l) => l.id === 'en-US')?.id ?? list[0].id,
      agent: a, agents: all, folder: m.store.root
    }
  })
  on('get', (m, _w, id: string) => {
    const x = m.view(id)
    return x ? { meeting: x, lines: m.words(id) ?? [] } : null
  })
  on('search', (m, _w, q: string) => m.store.search(String(q).slice(0, 200)))
  on('set', (_m, _w, o: { lang?: string; agent?: string; call?: boolean }) => {
    if (typeof o.lang === 'string' && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(o.lang)) kvSet('meetings.lang', o.lang)
    if (o.agent === 'claude' || o.agent === 'codex') kvSet('meetings.agent', o.agent)
    if (typeof o.call === 'boolean') kvSet('meetings.call', o.call ? '1' : '0')
  })

  on('start', async (m, win, o: { lang: string; call?: boolean; file?: string; title?: string }) => {
    if (recording()) return { why: 'A meeting is being recorded already.' }
    if (!o.file) {
      const mic = await micAccess()
      if (mic === 'denied' || mic === 'restricted') return { why: 'mic' }
    }
    if (recording()) return { why: 'A meeting is being recorded already.' }
    let made: Meeting
    try {
      made = m.start({ lang: String(o.lang), call: o.call === true, agent: shown ?? undefined, ...(o.file ? { file: String(o.file) } : {}), ...(o.title ? { title: String(o.title) } : {}) })
    } catch (e) {
      console.error('[meetings] could not start', e)
      return { why: 'The recording could not be started. Free some space if the disk is full, then try again.' }
    }
    const { id } = made
    if (!o.file) {
      signed = true
      signOn({
        win,
        time: () => clock(m.seconds),
        stop: () => void m.stop(id),
        show: () => {
          if (win.isDestroyed()) return
          if (win.isMinimized()) win.restore()
          win.show()
          win.focus()
          broadcastToWindows(MEETING_EVENT, { app: '', t: 'show', id })
        }
      })
    }
    // The page is what hears: when it goes (closed, reloaded, crashed) the recording ends there and is kept.
    const lost = (): void => {
      if (m.recording !== id) return
      void m.stop(id, { cut: true })
    }
    win.webContents.once('destroyed', lost)
    win.webContents.once('render-process-gone', lost)
    win.webContents.once('did-navigate', lost)
    return { id }
  })
  ipcMain.on('meetings:audio', (e, appId: string, id: string, pcm: ArrayBuffer) => {
    own(e)
    if (pcm instanceof ArrayBuffer && pcm.byteLength % 2 === 0) running.get(appId)?.add(id, new Int16Array(pcm))
  })
  on('stop', (m, _w, id: string) => void m.stop(id))

  on('hear-call', (m, _w, id: string) => m.hearCall(id))

  const SOUND = { filters: [{ name: 'Sound', extensions: SOUND_FILES }], properties: ['openFile' as const] }
  on('file', async (m, win, path: string | null, lang: string) => {
    const from = path ?? (await dialog.showOpenDialog(win, SOUND)).filePaths[0]
    if (!from) return null
    try {
      return { id: (await m.addFile(from, String(lang), shown ?? undefined)).id }
    } catch (e) {
      return { why: e instanceof Error ? e.message : 'This file could not be read.' }
    }
  })
  on('notes', (m, _w, text: string) => m.addNotes(String(text).slice(0, 500_000), shown ?? undefined)?.id ?? null)
  on('piece', (m, _w, id: string) => m.piece(id))
  on('said', (m, _w, id: string, to: number, text: string) => m.said(id, Number(to), String(text).slice(0, 20_000)))
  on('cannot-hear', (m, _w, id: string, why: string) => m.cannotHear(id, String(why)))

  on('sound', (m, _w, id: string) => {
    const x = m.store.get(id)
    const p = x && soundThere(m.store, x)
    return p ? { bytes: readFileSync(p), type: extname(p) === '.m4a' ? 'audio/mp4' : 'audio/wav' } : null
  })
  on('pdf', async (m, win, id: string) => {
    const x = m.store.get(id)
    if (!x?.minutes) return false
    const { filePath } = await dialog.showSaveDialog(win, { defaultPath: `${x.title.replace(/[/\\:*?"<>|]/g, ' ').trim() || 'Minutes'}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (!filePath) return false
    // Words from a stranger on a page of its own: escaped, and nothing in it runs or loads.
    const page = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, partition: 'meetings-pdf' } })
    try {
      await page.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(minutesPage(x))}`)
      await writeFile(filePath, await page.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { top: 0.8, bottom: 0.8, left: 0.8, right: 0.8 } }))
      return true
    } finally {
      page.destroy()
    }
  })
  on('again', async (m, _w, id: string, step: 'words' | 'minutes', who?: unknown) => {
    if (step === 'minutes') await agent(true)
    m.again(id, step === 'words' ? 'words' : 'minutes', who === 'claude' || who === 'codex' ? who : undefined)
  })
  on('rename', (m, _w, id: string, title: string) => m.rename(id, String(title)))
  on('point', (m, _w, id: string, list: MinutesList, item: string, set: Partial<MinutesItem> | null) => {
    if (!MINUTES_LISTS.includes(list)) return
    const text = (v: unknown): string | undefined => (typeof v === 'string' ? v.slice(0, 400) : undefined)
    m.point(id, list, item, set === null ? null : JSON.parse(JSON.stringify({ text: text(set.text), who: text(set.who), due: text(set.due), done: typeof set.done === 'boolean' ? set.done : undefined })))
  })
  on('delete', async (m, win, appId: string, id: string) => {
    const x = m.store.get(id)
    if (!x || m.recording === id) return false
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', message: `Delete “${x.title}”?`,
      detail: `${x.sound ? 'The recording, ' : ''}${x.sound ? 'the' : 'The'} transcript and the minutes are deleted for good.`,
      buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1
    })
    if (response !== 0 || !m.remove(id)) return false
    forgetOld(pathsOf(appId), id)
    // A picture of this process's memory can hold its words.
    void import('../memory-watch').then((w) => w.dropSnapshots())
    return true
  })
  on('folder', (m, _w, id?: string) => {
    if (id && m.store.get(id)) shell.showItemInFolder(m.store.path(id, 'meeting.json'))
    else void shell.openPath(m.store.root)
  })

  // --- what comes out of it, each on the person's own press ---------------------------------
  on('projects', () => allProjects().map((w) => ({ id: w.id, name: w.name })))
  const todoOf = (m: Meetings, id: string, item: string): { x: Meeting; i: MinutesItem } | null => {
    const x = m.store.get(id)
    const i = x?.minutes?.todos.find((t) => t.id === item)
    return x && i ? { x, i } : null
  }
  on('to-board', (m, _w, id: string, item: string, workspaceId: string, title: string) => {
    const t = todoOf(m, id, item)
    const w = getWorkspace(String(workspaceId))
    const words = String(title).trim()
    if (!t || !w || !words) return { why: 'That project is gone.' }
    addCard(w.id, words, { body: todoContext(t.x, t.i, m.words(id) ?? []), status: 'todo' })
    announceBoard(w.id)
    m.point(id, 'todos', item, { went: { kind: 'board', name: w.name } })
    return { ok: true as const }
  })
  on('to-agent', async (m, _w, id: string, item: string, workspaceId: string, text: string) => {
    const t = todoOf(m, id, item)
    const w = getWorkspace(String(workspaceId))
    const words = String(text).trim().slice(0, 8000)
    if (!t || !w || !words) return { why: 'That project is gone.' }
    const chatId = createChat(w.id)
    markPendingBranch(chatId)
    broadcastToWindows('projects:changed', {})
    const { askFromDot } = await import('../companion/rpc')
    const sent = await askFromDot(chatId, `${words}\n\n${todoContext(t.x, t.i, m.words(id) ?? [])}`)
    if (!sent.ok) return { why: `The chat was made, but its agent did not start: ${sent.error}`, chatId, workspaceId: w.id }
    m.point(id, 'todos', item, { went: { kind: 'agent', name: w.name } })
    return { ok: true as const, chatId, workspaceId: w.id }
  })
  on('mail-draft', async (_m, _w, o: { to: string; subject: string; body: string }) => {
    if (!mailConnected()) return { why: 'connect' }
    try {
      await callMail('draft', { to: String(o.to).split(/[,;\s]+/).filter(Boolean), subject: String(o.subject).slice(0, 300), body: String(o.body).slice(0, 100_000) })
      return { ok: true as const }
    } catch (e) {
      return { why: e instanceof Error ? e.message : 'Mail did not take it.' }
    }
  })

  // What a quit or a crash left half done, once the start-up work is over.
  setTimeout(() => {
    for (const a of allAppRows(getDb())) if (isMeetingsApp(a) && !leaving.has(a.id)) void engine(a.id).then((m) => m.resume()).catch((e) => console.error('[meetings]', e))
  }, process.env.COVE_USER_DATA ? 500 : 8000)
  app.on('will-quit', () => {
    for (const m of running.values()) m.close()
    signOff()
  })
}
