import { create } from 'zustand'
import { runsItself } from '../../../shared/app-catalog'
import type { AppGiven, AppStarted, UserApp } from '../../../shared/user-apps'
import { agentOf } from '../../../shared/app-catalog'
import type { Opened } from '../../../main/user-app-share'
import { isMeetingsApp } from '../../../shared/meetings'
import { showLocalMenu } from './local-menu'
import { useStore } from '../state'

/** The person's own apps, as this window knows them (main/user-apps.ts keeps them). */
interface Apps {
  apps: UserApp[]
  /** `apps` has been asked for once: before that, none means not known yet. */
  loaded: boolean
  /** The last try to read them did not work. */
  failed: boolean
  /** "What should your agent do?" is open. */
  asking: boolean
  /** Words the person already typed for it (the Apps page). */
  draft: string
  /** The app the Apps page shows on its own, or its whole list. */
  view: { item: string | null }
  /** "Send … to someone" is open, for this app. */
  send: string | null
  /** A received file, looked at and not yet added. */
  received: Exclude<Opened, null> | null
  /** The app whose chat is about to come out with the cursor in it. */
  changing: string | null
  /** "Let it work by itself" is open, for this app. */
  ownTime: string | null
  /** Apps whose conversation is folded away, by app id: used as a tool, not worked on. */
  solo: Record<string, boolean>
  /** Apps whose page stopped by itself. */
  gone: Record<string, boolean>
  /** Ready apps whose first screen (`start`) or whose page (`page`) the person asked for; else what is in it decides. */
  shows: Record<string, 'start' | 'page' | undefined>
  /** Something to say in an app's bar for a moment (why Undo did nothing). */
  note: { id: string; text: string } | null
}
const soloKey = (id: string): string => `appSolo:${id}`
export const useUserApps = create<Apps>(() => ({ apps: [], loaded: false, failed: false, asking: false, draft: '', changing: null, ownTime: null, view: { item: null }, send: null, received: null, solo: {}, gone: {}, shows: {}, note: null }))
const set = useUserApps.setState

function take(apps: UserApp[]): void {
  const solo: Record<string, boolean> = {}
  for (const a of apps) solo[a.id] = localStorage.getItem(soloKey(a.id)) === '1'
  set({ apps, solo, loaded: true, failed: false })
}

export const appOfChat = (apps: UserApp[], chatId?: string | null): UserApp | undefined =>
  chatId ? apps.find((a) => a.chatId === chatId) : undefined

export const askNewApp = (words?: unknown): void =>
  set({ asking: true, draft: typeof words === 'string' ? words : '' })
export const showApps = (): void => {
  set({ view: { item: null } })
  useStore.getState().setOverlay('apps')
}
export const setAppsView = (v: Partial<Apps['view']>): void =>
  set((s) => ({ view: { ...s.view, ...v } }))
const showAbout = (id: string): void => {
  set({ view: { item: id } })
  useStore.getState().setOverlay('apps')
}
export const askSend = (id: string): void => set({ send: id })
export const closeSend = (): void => set({ send: null })
export const closeReceived = (): void => {
  const got = useUserApps.getState().received
  if (got && 'token' in got) window.cove.userApps.fileCancel(got.token)
  set({ received: null })
}
/** A file by path, or one the person picks. */
export async function openAppFile(path?: string): Promise<void> {
  const got = await (path ? window.cove.userApps.fileRead(path) : window.cove.userApps.fileChoose()).catch(
    (): Opened => ({ why: 'The file could not be opened as an agent.' })
  )
  if (got) set({ received: got })
}
/**
 * Get: ours is added to the person's apps. Nothing opens and nothing runs; the button becomes Open.
 * Its chat stays folded away at first: the field above the app is where it starts.
 */
export async function getOurApp(catalogId: string): Promise<string | null> {
  const made = await window.cove.userApps.addOurs(catalogId, false).catch(() => null)
  if (made) setAppSolo(made.id, true)
  return made?.id ?? null
}
export const showStart = (id: string, what?: 'start' | 'page'): void => set((s) => ({ shows: { ...s.shows, [id]: what } }))
/** A ready app's own first screen, in place of its page: nothing is in it yet, or a new one is asked for. */
export const appFills = (a: UserApp | undefined, shows: Apps['shows']): boolean =>
  !!a && !!agentOf(a) && !runsItself(a) && (shows[a.id] === 'start' ? !a.working : shows[a.id] !== 'page' && !!a.agent?.blank)
export const refreshApps = (): Promise<void> => window.cove.userApps.list().then(take, () => set({ failed: true }))
/** The person's one action in the field above an app. */
export const startApp = (id: string, given: AppGiven): Promise<AppStarted> =>
  window.cove.userApps.start(id, given).catch(() => ({ ok: false as const, why: 'It could not be started. Try again.' }))
export const closeOwnTime = (): void => set({ ownTime: null })
export const setOwnTime = (id: string, when: string | null): Promise<boolean> =>
  window.cove.userApps.ownTime(id, when).catch(() => false)
export const closeNewApp = (): void => set({ asking: false })

/** Main shows it: the same way for a click here, ⌘K and an agent's tool. */
export const openApp = (id: string): void => void window.cove.userApps.open(id)

/** Reveal this app's existing conversation and put the cursor in its message box. */
export function changeApp(id: string): void {
  setAppSolo(id, false)
  set({ changing: id })
  openApp(id)
}
export function setAppSolo(id: string, on: boolean): void {
  if (on) localStorage.setItem(soloKey(id), '1')
  else localStorage.removeItem(soloKey(id))
  set((s) => ({ solo: { ...s.solo, [id]: on } }))
}
export function appBack(id: string): void {
  set((s) => ({ gone: { ...s.gone, [id]: false } }))
}

let noteTimer: ReturnType<typeof setTimeout> | undefined
export function sayInApp(id: string, text: string): void {
  clearTimeout(noteTimer)
  set({ note: { id, text } })
  noteTimer = setTimeout(() => set({ note: null }), 5000)
}

export async function undoApp(id: string): Promise<void> {
  const r = await window.cove.userApps.undo(id)
  sayInApp(id, r.ok ? 'Last change undone' : r.why)
}

export async function deleteApp(app: UserApp): Promise<void> {
  if (!(await window.cove.userApps.delete(app.id))) return
  localStorage.removeItem(soloKey(app.id))
  await useStore.getState().refreshChats()
  const home = await window.cove.desktopChatHome?.()
  const s = useStore.getState()
  // It was on screen: back to the project behind it, not an archived chat with no app.
  if (home && s.overlay === 'chats' && s.activeChatId[home.workspaceId] === app.chatId) s.setOverlay(null)
}

/** What can be done with an app, wherever it is right-clicked or its ··· is pressed. */
export function appMenu(app: UserApp, x: number, y: number, rename: () => void, remove?: () => void): void {
  // Drawn by Superagent: there is no page to change, send or undo.
  if (isMeetingsApp(app))
    return showLocalMenu(x, y, [
      { label: 'Rename…', run: rename },
      { label: 'About this agent', run: () => showAbout(app.id) },
      ...(remove ? [{ label: 'Remove from Your agents', run: remove }] : []),
      { label: 'Move to Trash…', run: () => void deleteApp(app) }
    ])
  showLocalMenu(x, y, [
    { label: runsItself(app) ? 'Ask' : 'Change', run: () => changeApp(app.id) },
    { label: 'Rename…', run: rename },
    // One that Superagent runs itself has no page to send or to undo.
    ...(runsItself(app)
      ? []
      : [
          { label: 'Send to someone…', run: () => askSend(app.id) },
          { label: 'Undo last change', enabled: app.undo > 0, run: () => void undoApp(app.id) }
        ]),
    { label: 'About this agent', run: () => showAbout(app.id) },
    ...(remove ? [{ label: 'Remove from Your agents', run: remove }] : []),
    { label: 'Move to Trash…', run: () => void deleteApp(app) }
  ])
}

/** Once, when the window starts. Returns the way to stop. */
export function startUserApps(): () => void {
  const api = window.cove.userApps
  void refreshApps()
  const waiting = (): void =>
    void api
      .fileWaiting()
      .catch((): Opened => ({ why: 'The file could not be opened as an agent.' }))
      .then((got) => got && set({ received: got }))
  waiting()
  const offs = [
    api.onFile(waiting),
    api.onChanged(take),
    api.onGone((id) => set((s) => ({ gone: { ...s.gone, [id]: true } }))),
    api.onOpen(({ chatId }) => {
      void (async () => {
        const home = await window.cove.desktopChatHome?.()
        if (!home) return
        // Main may have just switched workspace to where the app lives.
        await useStore.getState().refresh()
        await useStore.getState().refreshChats()
        await useStore.getState().loadChats(home.workspaceId)
        take(await api.list())
        const sp = useStore.getState().split
        const at = sp ? sp.tiles.findIndex((t) => t.ws === home.workspaceId && t.chat === chatId) : -1
        if (at >= 0) return useStore.getState().focusTile(at)
        useStore.getState().selectChat(home.workspaceId, chatId)
        window.dispatchEvent(new CustomEvent('cove:open-chats'))
      })()
    })
  ]
  return () => offs.forEach((off) => off())
}
