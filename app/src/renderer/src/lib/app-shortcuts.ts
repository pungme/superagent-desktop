import { cmdKey, ctrlKey } from './platform'
import { useEffect, useRef } from 'react'
import { useStore } from '../state'
import { openAgentFull, openConductor } from './open-conductor'
import { digitOf, stepIn } from '../../../shared/shortcut-sheet'
import { moveBy, numberedTargets } from '../../../shared/conductor-order'
import { caretAtEnd, cmdOnly, isComposer, isEditable, overlayOpen, plain, shown } from './keyboard'

/**
 * The app's own shortcuts that are not tied to one component (shared/shortcut-sheet.ts lists them
 * all). ⌘ chords arrive as menu actions from main/menu.ts, so they work wherever the keyboard is,
 * a page or the simulator included; the bare keys (/, ?, ⌃Tab, the question's 1–9 and Esc, ⌘↓)
 * are heard here, and never while text is being edited unless the key is meant for that.
 */

/** localStorage: the Conductor's agents column is hidden (⌃⌘A). Read by ChatDesk. */
export const AGENTS_HIDDEN = 'cove.agentsHidden'

/** On window: open the quick search, as ⌘K does. Any search icon sends it. */
export const OPEN_SEARCH = 'cove:open-search'

/** On the narrow agents list's search icon: open that list's own box in place (⌘F). */
export const FIND_AGENTS = 'cove:find-agents'

/** The projects in the sidebar's order (browser tabs are not projects). */
export function projectIds(): string[] {
  return useStore
    .getState()
    .tree.flatMap((g) => g.workspaces)
    .filter((w) => w.kind !== 'browser')
    .map((w) => w.id)
}

/** The projects that have a Conductor, in the sidebar's Conductor order. */
async function conductorIds(): Promise<string[]> {
  const rows = await window.cove.conductorOverview().catch(() => [])
  return rows.map((r) => r.workspaceId)
}

/** The previous / next project's Conductor, round the end. */
export async function stepConductor(d: 1 | -1): Promise<void> {
  const ids = await conductorIds()
  const next = stepIn(ids, useStore.getState().activeWorkspaceId, d)
  if (next) await openConductor(next)
}

/** ⌘N: the N-th Conductor in the sidebar's order, then the projects without one (where you left them). */
export async function goToProject(n: number): Promise<void> {
  const ids = await conductorIds()
  const id = numberedTargets(ids, projectIds())[n - 1]
  if (!id) return
  if (ids.includes(id)) await openConductor(id)
  else useStore.getState().setActive(id)
}

/**
 * ⌃⌥⌘↑/↓: moves a Conductor one place up or down. The card that has the keyboard focus, else the
 * project on screen. The sidebar animates it (`cove:conductor-order`) and main keeps the order.
 */
export async function moveConductor(d: 1 | -1): Promise<void> {
  const ids = await conductorIds()
  const focused = (document.activeElement as HTMLElement | null)
    ?.closest<HTMLElement>('[data-testid="sidebar-conductor-row"]')
    ?.getAttribute('data-ws')
  const id = focused && ids.includes(focused) ? focused : useStore.getState().activeWorkspaceId
  if (!id || !ids.includes(id)) return
  const order = moveBy(ids, id, d)
  if (order.join() === ids.join()) return
  window.dispatchEvent(new CustomEvent('cove:conductor-order', { detail: { order } }))
  await window.cove.conductorReorder(order).catch(() => false)
}

/** ⌘⇧C: this project's Conductor; one without asks to start it (no dead end). */
export async function openThisConductor(start: (workspaceId: string) => void): Promise<void> {
  const s = useStore.getState()
  const id = s.activeWorkspaceId
  const ws = id ? s.tree.flatMap((g) => g.workspaces).find((w) => w.id === id) : undefined
  if (!id || !ws || ws.kind === 'browser' || s.overlay) {
    // Not in a project (Chats, Today…): the first Conductor there is.
    const first = (await conductorIds())[0]
    if (first) await openConductor(first)
    return
  }
  const state = await window.cove.conductorGet(id).catch(() => null)
  if (state) await openConductor(id)
  else start(id)
}

export function toggleAgentsColumn(): void {
  const hidden = localStorage.getItem(AGENTS_HIDDEN) === '1'
  localStorage.setItem(AGENTS_HIDDEN, hidden ? '0' : '1')
  window.dispatchEvent(new CustomEvent('cove:agents-column'))
}

/** An option button of a question that is still open (not the "Other…" one). */
const OPTION = '.easy-choices:not(.answered):not(.stale) .easy-choice:not(.easy-choice-other)'

/** Put the keyboard on a question's first option, scrolled into view and lit for a moment. */
function focusQuestion(group: Element): boolean {
  const first = group.querySelector<HTMLElement>(OPTION)
  if (!first) return false
  first.focus({ preventScroll: true })
  first.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  const box = group.closest('.cr-question, .easy-choices') ?? group
  box.classList.remove('kbd-flash')
  void (box as HTMLElement).offsetWidth
  box.classList.add('kbd-flash')
  window.setTimeout(() => box.classList.remove('kbd-flash'), 1200)
  return true
}

/**
 * ⌘⇧I: the newest question waiting on you. On the Conductor's list that is the first agent card
 * that asks (Needs you is the list's top group); one whose question is not drawn on its card is
 * opened, which lands on its request. Elsewhere, the open question in the chat on screen.
 */
export function findQuestion(): boolean {
  const panel = [...document.querySelectorAll('[data-testid="conductor-panel"]')].find(shown)
  if (panel) {
    const live = panel.querySelector('.cd-view:not(.cd-out)') ?? panel
    const card = [...live.querySelectorAll('[data-testid="conductor-card-ask"]')].find(shown)
    if (card && focusQuestion(card)) return true
    const row = [
      ...live.querySelectorAll<HTMLElement>(
        '[data-testid="conductor-session"][data-state="needs-you"]'
      )
    ].find(shown)
    const chat = row?.dataset.chat
    const ws = useStore.getState().activeWorkspaceId
    if (chat && ws) {
      void openAgentFull(ws, chat)
      return true
    }
  }
  const asks = [...document.querySelectorAll('.workspace-view .easy-choices')].filter(
    (g) => shown(g) && g.querySelector(OPTION)
  )
  const last = asks[asks.length - 1]
  return !!last && focusQuestion(last)
}

export async function goToQuestion(): Promise<void> {
  if (findQuestion()) return
  // Not on screen: the project's Conductor may hold one. Open it and look again once it is up.
  const id = useStore.getState().activeWorkspaceId
  if (!id) return
  const state = await window.cove.conductorGet(id).catch(() => null)
  if (!state || !state.sessions.some((x) => x.ask || x.approval)) return
  await openConductor(id)
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 100))
    if (findQuestion()) return
  }
}

/** ⌘F: find in the file you are in; else the search in Settings; the agents' search in the Conductor; anywhere else the palette, which searches the chats. */
export function find(openPalette: () => void): void {
  // In an open file or the file list: the file's own find bar.
  if (document.activeElement?.closest('.file-viewer, .file-tree')) {
    const ask = new CustomEvent('cove:find-in-file', { cancelable: true })
    if (!window.dispatchEvent(ask)) return
  }
  const search = [
    ...document.querySelectorAll<HTMLInputElement>('.settings-search, .cd-search')
  ].find(shown)
  if (search) {
    search.focus()
    search.select()
    return
  }
  // A narrow agents list has no box until it is asked for: open it (it takes the focus itself).
  // Not a click: clicking the icon opens the quick search.
  const opener = [...document.querySelectorAll<HTMLButtonElement>('.cd-search-open')].find(shown)
  if (opener) {
    opener.dispatchEvent(new CustomEvent(FIND_AGENTS))
    return
  }
  openPalette()
}

/** ⌘T: a new chat in the project on screen; in Chats (or nowhere) a new one there. */
export function newChatHere(): void {
  const s = useStore.getState()
  const id = s.activeWorkspaceId
  if (!id || s.overlay === 'chats' || s.overlay === 'computer') {
    window.dispatchEvent(new CustomEvent('cove:new-chat'))
    return
  }
  void s.newChat(id)
}

export function useAppShortcuts(opts: {
  openPalette: () => void
  openShortcuts: () => void
  startConductor: (workspaceId: string) => void
}): void {
  const ref = useRef(opts)
  useEffect(() => {
    ref.current = opts
  })

  // The menu bar's items (main/menu.ts → preload onMenu).
  useEffect(
    () =>
      window.cove.onMenu((action) => {
        const o = ref.current
        const n = /^project-([1-9])$/.exec(action)?.[1]
        if (n) return void goToProject(Number(n))
        switch (action) {
          case 'new-chat-here':
            return newChatHere()
          case 'find':
            return find(o.openPalette)
          case 'toggle-agents':
            return toggleAgentsColumn()
          case 'conductor':
            return void openThisConductor(o.startConductor)
          case 'agent-full':
          case 'agent-keep':
            // Answered by the Conductor's list, where an agent is open.
            return void window.dispatchEvent(new CustomEvent(`cove:${action}`))
          case 'conductor-prev':
            return void stepConductor(-1)
          case 'conductor-next':
            return void stepConductor(1)
          case 'conductor-move-up':
            return void moveConductor(-1)
          case 'conductor-move-down':
            return void moveConductor(1)
          case 'agents-back':
            return void window.dispatchEvent(
              new CustomEvent('cove:agents-nav', { detail: { d: -1 } })
            )
          case 'agents-forward':
            return void window.dispatchEvent(
              new CustomEvent('cove:agents-nav', { detail: { d: 1 } })
            )
          case 'question':
            return void goToQuestion()
          case 'focus-composer':
            return void window.dispatchEvent(new CustomEvent('cove:command-focus-composer'))
          case 'newest':
            return void window.dispatchEvent(new CustomEvent('cove:jump-newest'))
          case 'stop':
            return void window.dispatchEvent(new CustomEvent('cove:command-stop-agent'))
          case 'shortcuts':
            return o.openShortcuts()
        }
      }),
    []
  )

  useEffect(() => {
    // A question with the keyboard on it: 1–9 pick that option, Esc is "Not now" (on an agent's
    // card) or back to the message box (in a chat). Caught first, so nothing else reads the digit.
    const onCapture = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return
      // A picture of the question open in the viewer (focus stays on its tile): Esc closes the
      // viewer, never "Not now", and a digit picks nothing.
      if (overlayOpen()) return
      const a = document.activeElement
      const group = a instanceof HTMLElement ? a.closest('.easy-choices') : null
      if (!group || isEditable(a)) return
      const n = plain(e) ? digitOf(e.code) : 0
      if (n) {
        const opts = [
          ...group.querySelectorAll<HTMLElement>('.easy-choice:not(.easy-choice-other)')
        ]
        if (!opts[n - 1]) return
        e.preventDefault()
        e.stopPropagation()
        opts[n - 1].click()
        return
      }
      if (e.key === 'Escape' && plain(e)) {
        e.preventDefault()
        e.stopPropagation()
        const dismiss = group
          .closest('.cr-question')
          ?.querySelector<HTMLElement>('[data-testid="conductor-ask-dismiss"]')
        if (dismiss) dismiss.click()
        else window.dispatchEvent(new CustomEvent('cove:command-focus-composer'))
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return
      const t = e.target
      // ⌘↓: the newest message. In a text field it first does its own job (caret to the end).
      if (e.key === 'ArrowDown' && cmdOnly(e)) {
        if (isEditable(t) && !(isComposer(t) && caretAtEnd(t))) return
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('cove:jump-newest'))
        return
      }
      // ⌃Tab / ⌃⇧Tab: the next / previous project's Conductor (a split keeps them for its windows).
      if (e.key === 'Tab' && e.ctrlKey && !e.metaKey && !e.altKey) {
        if (useStore.getState().split || overlayOpen()) return
        e.preventDefault()
        void stepConductor(e.shiftKey ? -1 : 1)
        return
      }
      if (isEditable(t) || overlayOpen()) return
      // / puts the keyboard in the message box; ? shows the shortcuts.
      if (e.key === '/' && plain(e)) {
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('cove:command-focus-composer'))
      } else if (e.key === '?' && !cmdKey(e) && !ctrlKey(e) && !e.altKey) {
        e.preventDefault()
        ref.current.openShortcuts()
      }
    }
    // Settings → Keyboard's and the palette's "All shortcuts".
    const onShow = (): void => ref.current.openShortcuts()
    window.addEventListener('cove:show-shortcuts', onShow)
    window.addEventListener('keydown', onCapture, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('cove:show-shortcuts', onShow)
      window.removeEventListener('keydown', onCapture, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [])
}
