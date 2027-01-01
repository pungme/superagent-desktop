import { isMac, keyLabel } from '../lib/platform'
import { cmdKey, ctrlKey } from '../lib/platform'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore, useOverlayLock, isChatHomeWorkspace } from '../state'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { holdPaletteFocus } from '../lib/palette-focus'
import { MatchText } from './MatchText'
import { fuzzyFilter, fuzzyScore } from '../lib/fuzzy'
import { stateTone, titleWithoutKey } from '../../../shared/conductor'
import { isUntested, reviewedLabel } from '../../../shared/review-words'
import { STATE_WORD } from '../../../shared/conductor-state'
import {
  agentScore,
  conductorLine,
  conductorScore,
  conductorSectionScore,
  needsYouAgents,
  searchAgents,
  type AgentHit,
  type PaletteConductor
} from '../../../shared/palette-conductor'
import { askNewApp, showApps, openApp, useUserApps } from '../lib/user-apps'
import { AppTile } from './AppTile'
import type { UserApp } from '../../../shared/user-apps'
import { allSaved, readSaved } from '../lib/saved-prompts'
import { openBrowserLibrary } from '../lib/browser-library'
import { LIBRARY_KEYS, openPromptLibrary, insertFromLibrary, useLibrary } from '../lib/prompt-library'
import { searchLibrary } from '../../../shared/prompt-library'
import { ProjectIcon, ProjectTile } from './ProjectIcon'
import { AgentIcon } from './AgentIcon'
import { AgentRef, refColumn } from './AgentRef'
import { askRemoveConductor } from '../lib/remove-conductor'
import { askStartConductor, folderProjects } from '../lib/start-surface'
import { openAgentFull, openConductor } from '../lib/open-conductor'
import { revealWorkspace } from '../lib/reveal-workspace'
import { useProjectIcon } from '../hooks/useProjectIcon'
import type { Workspace } from '../../../preload'
import type { SplitTile } from '../lib/split'
import { cancelChatDrag, finishChatDrag, moveChatDrag } from '../lib/split-drag'
import './agent-state.css'
import './agent-stopped.css'
import './agent-state-menu.css'
import './command-palette.css'
import { settingDef } from '../lib/settings-index'
import { matchingLine, type SearchHas, type SearchHit } from '../lib/settings-search'
import { paletteSettings, settingPlace, settingsSectionScore } from '../lib/palette-settings'
import { SettingIcon } from './SettingIcon'
import { NavIcon } from './SettingsNavIcon'

/** The most results drawn for a query. */
const MAX_RESULTS = 50
/** Never just "Agents": that is the page of the person's own (the agent store), found in the same list. */
const CONDUCTOR_AGENTS = 'Conductor agents'
/** Agents shown per section: the best few, the rest are a more exact query away. */
const MAX_AGENTS = 8
const MAX_CLOSED = 5
const MAX_CONDUCTORS = 8

interface PaletteItem {
  id: string
  label: string
  subtitle?: string
  shortcut?: string
  /** Extra text a query can match beyond the visible label. */
  keywords?: string
  /** The name it had before: typing that ranks it as if it still had it. */
  was?: string
  /** A project, or a chat's project: shown with that project's icon, the
   *  same one the sidebar shows, so you can tell results apart at a glance. */
  workspace?: Workspace
  /** An app the person made: shown with its own tile. */
  app?: UserApp
  /** This lands you in a conversation: put the cursor in its composer, so the
   *  next thing you do is type, not click. */
  thenType?: boolean
  /** The person's own: an agent working the screen does not press it. */
  agentOff?: boolean
  /** What ↩ does, when it is not "Open". */
  verb?: string
  run: () => void
  /** ⌘↩ on a chat: open it in a window beside the one on screen (split view). */
  beside?: () => void
  /** A chat, or a project's chat, can be dragged out onto the windows: a split. */
  tile?: SplitTile
  /** A Conductor row (its project's tile, a "Conductor" badge and its agents' state). */
  conductor?: PaletteConductor
  /** An agent row (topic icon, id pill, state pill, "Conductor › project"). */
  hit?: AgentHit
  /** ⌥↩ on an agent: its Conductor, with nothing opened over it. */
  toConductor?: () => void
  /** ⇥: ask this project's Conductor (the box then sends to it). */
  askScope?: string
  /** The "Send to the Conductor" row of the ask mode. */
  send?: { conductor: PaletteConductor; text: string }
  /** A setting or a page of Settings. It only goes there, never changes it. */
  setting?: SearchHit
}

/** Actions that open a page of Settings themselves: that page is not listed twice. */
const PAGE_ACTIONS: Record<string, string> = {
  'nav.statistics': 'statistics',
  'nav.skills': 'skills'
}

const openSetting = (hit: SearchHit): void => {
  window.dispatchEvent(
    new CustomEvent('cove:open-settings', {
      detail: { section: hit.section, setting: hit.setting, find: true }
    })
  )
}

/**
 * Send a message to a project's Conductor as if typed in its message box: open it, then hand the
 * text to its chat once that chat is mounted (EasyChat's `cove:send-to-chat`; it marks it taken).
 */
async function sendToConductor(c: PaletteConductor, text: string): Promise<void> {
  await openConductor(c.workspaceId)
  const started = Date.now()
  const attempt = (): void => {
    const detail = { chatId: c.mainChatId, text, taken: false }
    window.dispatchEvent(new CustomEvent('cove:send-to-chat', { detail }))
    if (!detail.taken && Date.now() - started < 10_000) window.setTimeout(attempt, 120)
  }
  attempt()
}

/** How well a plain result fits, on the agents' scale, so sections can be ordered by their best. */
function plainScore(item: PaletteItem, query: string): number {
  const q = query.trim().toLowerCase()
  const label = nameFor(item, q).toLowerCase()
  if (label.includes(q)) return 500 - label.indexOf(q)
  return fuzzyScore(query, `${item.label} ${item.keywords ?? ''}`) ?? 0
}
/** What it is found by: the name it had before, when that is what is being typed. */
const nameFor = (item: PaletteItem, query: string): string =>
  item.was?.toLowerCase().startsWith(query.trim().toLowerCase()) ? item.was : item.label

/** Is this element actually on screen (not inside a hidden chat or page)? */
const shown = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && el.isConnected && el.offsetParent !== null

/**
 * Put the cursor in the composer of whichever conversation ends up on screen.
 * Tried for a while: the chat may still be mounting, or its agent still
 * starting (the field is disabled until it has). Given up on the moment focus
 * is somewhere else you can see — you clicked something — so it never pulls
 * the cursor away from where you put it.
 *
 * It keeps looking after the first success, until the cursor has stayed put:
 * on the first frame the conversation you are leaving can still be the one on
 * screen, and focusing its composer just before it is hidden left the cursor
 * nowhere.
 */
function focusComposerSoon(): void {
  const started = Date.now()
  let held = 0
  const attempt = (): void => {
    const composer = [
      ...document.querySelectorAll<HTMLTextAreaElement>('textarea.easy-input')
    ].find((el) => shown(el) && !el.disabled)
    const active = document.activeElement
    if (active !== composer && active !== document.body && shown(active)) return
    if (composer && active === composer) {
      if (++held >= 5) return
    } else {
      held = 0
      composer?.focus()
    }
    if (Date.now() - started < 15000) window.setTimeout(attempt, 60)
  }
  // After the palette has gone: it is what holds focus until it unmounts.
  requestAnimationFrame(attempt)
}

/**
 * A result pulled out of the palette onto the windows. The palette steps aside
 * as soon as the pointer really moves, so the windows and the drop preview are
 * what you see; from there it lands like a chat dragged from the sidebar.
 */
function dragOut(e: React.PointerEvent, tile: SplitTile, close: () => void): void {
  if (e.button !== 0 || cmdKey(e) || e.altKey || ctrlKey(e) || e.shiftKey) return
  const x0 = e.clientX
  const y0 = e.clientY
  let carried = false
  const move = (ev: PointerEvent): void => {
    if (!carried && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return
    if (!carried) {
      carried = true
      close()
    }
    moveChatDrag(tile, ev.clientX, ev.clientY)
  }
  const done = (): void => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('keydown', esc, true)
  }
  const up = (ev: PointerEvent): void => {
    done()
    if (carried && useStore.getState().splitDrag) finishChatDrag(ev.clientX, ev.clientY)
  }
  const esc = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return
    done()
    if (carried) cancelChatDrag()
  }
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('keydown', esc, true)
}

interface Group {
  title: string
  items: PaletteItem[]
}

const dispatch = (name: string): void => {
  window.dispatchEvent(new CustomEvent(name))
}

/**
 * ⌘K. Superhuman's shape: everything the app can do is one search away, every
 * result shows the direct shortcut it already has (or could have), and typing
 * a name jumps straight to a project or a conversation — so the palette is
 * both a fast path AND how you learn the fast paths that don't need it.
 *
 * Conductors and their agents are first-class here (2026-12-02): their own sections (Needs you
 * first while the box is empty), each kind drawn as itself (a Conductor with its project tile and
 * state, an agent with its topic icon, id, state pill and "Conductor › project"), actions in the
 * footer (↩ open in the Conductor, ⌘↩ beside, ⌥↩ its Conductor) and ⇥ to ask a project's
 * Conductor: the box then sends what you type to it.
 */
export function CommandPalette({
  open,
  onClose
}: {
  open: boolean
  onClose: () => void
}): React.JSX.Element | null {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  /** Ask mode: the project whose Conductor gets what is typed (⇥ on a Conductor or agent). */
  const [scope, setScope] = useState<string | null>(null)
  // The pointer is a vote only once it has moved. A palette opens under
  // wherever the pointer happens to rest, and the row under it was taken for
  // a hover: the first result lost its highlight before a key was pressed.
  // Until the pointer actually moves the keyboard has it; from then on the
  // pointer does, as in any menu.
  const [pointerLive, setPointerLive] = useState(false)
  // Where the pointer was last seen. Seeded by the enter event the palette
  // gets for opening under a still pointer; a move to the same place (Chromium
  // sends one when content scrolls under the pointer, as the highlighted row
  // does) is no vote, a move anywhere else is.
  const pointerAt = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (open) pointerAt.current = null
  }, [open])
  const pointerSeen = (e: React.MouseEvent): boolean => {
    const last = pointerAt.current
    pointerAt.current = { x: e.clientX, y: e.clientY }
    if (!last || (last.x === e.clientX && last.y === e.clientY)) return false
    if (!pointerLive) setPointerLive(true)
    return true
  }
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const tree = useStore((s) => s.tree)
  const chats = useStore((s) => s.chats)
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId)
  const activeChatId = useStore((s) => s.activeChatId)

  useOverlayLock(open)
  // Esc leaves the ask mode first, then closes.
  useEscapeClose(() => {
    if (scope) {
      setScope(null)
      setSelected(0)
    } else onClose()
  }, open)

  // Reset when the palette opens — during render, not an effect: an effect's
  // setState runs a beat after the render that flipped `open`, so the very
  // first frame showed the previous session's leftover query and selection.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setQuery('')
      setSelected(0)
      setScope(null)
      setPointerLive(false)
    }
  }

  useEffect(() => {
    if (!open) return
    // The shell takes the OS keyboard focus (a browser pane or terminal view may still
    // hold it), then the field is claimed now and again for a moment if anything
    // takes it back: a chat switch, the composer, a closing menu.
    return holdPaletteFocus({
      field: () => inputRef.current,
      active: () => document.activeElement,
      inside: (el) => !!el && !!panelRef.current?.contains(el),
      focusShell: () => window.cove.browserFocusShell(),
      later: (fn, ms) => {
        if (ms === 0) {
          const id = requestAnimationFrame(fn)
          return () => cancelAnimationFrame(id)
        }
        const id = window.setTimeout(fn, ms)
        return () => window.clearTimeout(id)
      }
    })
  }, [open])

  // What this Mac has, as Settings asks it: nothing is offered until known.
  const [has, setHas] = useState<SearchHas>({ control: false, mac: isMac, lid: false })
  useEffect(() => {
    if (!open) return
    let alive = true
    void Promise.all([window.cove.dotAvailable?.(), window.cove.hasLid?.()]).then(
      ([control, lid]) => alive && setHas({ control: !!control, mac: isMac, lid: !!lid })
    )
    return () => {
      alive = false
    }
  }, [open])

  const workspaces = useMemo(() => tree.flatMap((g) => g.workspaces), [tree])
  const wsById = useMemo(() => new Map(workspaces.map((w) => [w.id, w])), [workspaces])
  const currentWorkspace = activeWorkspaceId ? wsById.get(activeWorkspaceId) : undefined
  const currentChatId = activeWorkspaceId ? activeChatId[activeWorkspaceId] : undefined
  const currentArchived = Boolean(
    activeWorkspaceId &&
      currentChatId &&
      chats[activeWorkspaceId]?.find((c) => c.id === currentChatId)?.archivedAt != null
  )

  // Every Conductor and all its agents (closed too), read when the palette opens and kept
  // current while it is open: states move under you (one IPC, no git).
  const [directory, setDirectory] = useState<PaletteConductor[]>([])
  useEffect(() => {
    if (!open) return
    let alive = true
    let timer = 0
    const load = (): void => {
      void window.cove
        .conductorDirectory()
        .then((d) => alive && setDirectory(d))
        .catch(() => undefined)
    }
    load()
    const off = window.cove.onConductorChanged(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(load, 250)
    })
    return () => {
      alive = false
      window.clearTimeout(timer)
      off()
    }
  }, [open])
  const conductorOf = useMemo(() => new Map(directory.map((c) => [c.workspaceId, c])), [directory])
  // Agents and Mains are drawn as themselves, never again as plain chats.
  const agentByChat = useMemo(() => {
    const m = new Map<string, AgentHit>()
    for (const conductor of directory)
      for (const agent of conductor.agents) m.set(agent.chatId, { agent, conductor })
    return m
  }, [directory])
  const mainChats = useMemo(() => new Map(directory.map((c) => [c.mainChatId, c])), [directory])

  // The chat list also keeps the open projects of other workspaces (mounted, hidden); the palette
  // lists the workspace on screen, as before.
  const parked = useStore((s) => s.parked)
  const allChats = useMemo(() => {
    const away = new Set(parked.map((w) => w.id))
    return Object.entries(chats).flatMap(([workspaceId, list]) =>
      away.has(workspaceId) ? [] : list.map((c) => ({ ...c, workspaceId }))
    )
  }, [chats, parked])

  // The other workspaces' (Spaces') projects and chats: the store holds only the one on screen, so
  // a name typed here would miss everything elsewhere. Read when the palette opens.
  const [elsewhere, setElsewhere] = useState<Awaited<ReturnType<typeof window.cove.chatElsewhere>>>(
    { projects: [], chats: [] }
  )
  useEffect(() => {
    if (!open) return
    let alive = true
    void window.cove
      .chatElsewhere?.()
      .then((e) => alive && setElsewhere(e))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [open])
  const parkedById = useMemo(() => new Map(parked.map((w) => [w.id, w])), [parked])

  const projectNames = useMemo(() => {
    const m = new Map<string, string>()
    for (const w of workspaces) m.set(w.id, w.name)
    return m
  }, [workspaces])

  // Any project's chat and any loose chat (Chats) can share the window.
  const canSplit = useCallback(
    (wsId: string): boolean => projectNames.has(wsId) || isChatHomeWorkspace(wsId),
    [projectNames]
  )

  // What dragging a project out carries: the chat it shows, or its newest.
  const projectTile = useCallback(
    (wsId: string): SplitTile | undefined => {
      const chat =
        activeChatId[wsId] ??
        allChats.filter((c) => c.workspaceId === wsId).sort((a, b) => b.updatedAt - a.updatedAt)[0]
          ?.id
      return chat ? { ws: wsId, chat } : undefined
    },
    [activeChatId, allChats]
  )

  // A conversation in Chats belongs to no project: its workspace is not in the
  // tree, so there is nothing for setActive to show. It opens the way the
  // sidebar's Chats list opens it.
  const openChat = useCallback(
    (workspaceId: string, chatId: string): void => {
      const store = useStore.getState()
      if (projectNames.has(workspaceId)) store.setActive(workspaceId)
      store.selectChat(workspaceId, chatId)
      if (!projectNames.has(workspaceId)) dispatch('cove:open-chats')
    },
    [projectNames]
  )

  /**
   * Open a project, or one of its chats, of another workspace (Space): switch to that Space first,
   * then open it as the sidebar would. A loose chat (Chats) of another Space switches to its Space.
   */
  const openElsewhere = useCallback(
    async (workspaceId: string, spaceId: string, chatId?: string): Promise<void> => {
      const isProject = !isChatHomeWorkspace(workspaceId)
      if (isProject) await revealWorkspace(workspaceId)
      else {
        await useStore
          .getState()
          .switchSpace(spaceId)
          .catch(() => undefined)
        await useStore.getState().refresh()
      }
      const store = useStore.getState()
      if (isProject) store.setActive(workspaceId)
      if (chatId) store.selectChat(workspaceId, chatId)
      if (!isProject) dispatch('cove:open-chats')
    },
    []
  )

  /** An agent as a row: opens in its Conductor's view, like a click on its card. */
  const agentItem = useCallback(
    (h: AgentHit, prefix: string): PaletteItem => {
      const ws = h.conductor.workspaceId
      const chatId = h.agent.chatId
      const inTree = projectNames.has(ws)
      return {
        id: `${prefix}.agent.${chatId}`,
        label: titleWithoutKey(h.agent.title) || h.agent.title || 'Agent',
        hit: h,
        workspace: wsById.get(ws),
        run: () => void openAgentFull(ws, chatId),
        beside: inTree ? () => void useStore.getState().openBeside(ws, chatId) : undefined,
        toConductor: () => {
          window.dispatchEvent(
            new CustomEvent('cove:conductor-list', { detail: { workspaceId: ws } })
          )
          void openConductor(ws)
        },
        askScope: ws,
        tile: inTree ? { ws, chat: chatId } : undefined
      }
    },
    [projectNames, wsById]
  )

  /** A project's Conductor as a row. */
  const conductorItem = useCallback(
    (c: PaletteConductor, prefix: string): PaletteItem => {
      const inTree = projectNames.has(c.workspaceId)
      return {
        id: `${prefix}.conductor.${c.workspaceId}`,
        label: c.name,
        conductor: c,
        workspace: wsById.get(c.workspaceId),
        run: () => void openConductor(c.workspaceId),
        beside: inTree
          ? () => void useStore.getState().openBeside(c.workspaceId, c.mainChatId)
          : undefined,
        askScope: c.workspaceId,
        tile: inTree ? { ws: c.workspaceId, chat: c.mainChatId } : undefined
      }
    },
    [projectNames, wsById]
  )

  const sendItem = useCallback(
    (c: PaletteConductor, text: string): PaletteItem => ({
      id: `send.${c.workspaceId}`,
      label: `Ask the ${c.name} Conductor`,
      send: { conductor: c, text },
      workspace: wsById.get(c.workspaceId),
      askScope: c.workspaceId,
      run: () => {
        if (text.trim()) void sendToConductor(c, text.trim())
      }
    }),
    [wsById]
  )

  const currentChatCommands = useMemo<PaletteItem[]>(() => {
    if (!currentWorkspace) return []
    const items: PaletteItem[] = [
      {
        id: 'cmd.new-chat',
        label: 'New chat',
        subtitle: currentWorkspace.name,
        shortcut: '⌘T',
        thenType: true,
        run: () => void useStore.getState().newChat(currentWorkspace.id)
      }
    ]
    if (currentChatId) {
      items.push(
        {
          id: 'cmd.focus-composer',
          label: 'Focus composer',
          shortcut: '⌘L',
          run: () => dispatch('cove:command-focus-composer')
        },
        {
          id: 'cmd.copy-prompt-link',
          label: 'Copy prompt link',
          subtitle: 'A link that opens this prompt drafted, never sent',
          keywords: 'share link url prompt',
          run: () => dispatch('cove:command-copy-prompt-link')
        },
        {
          id: 'cmd.stop-agent',
          label: 'Stop agent',
          shortcut: '⌘.',
          run: () => dispatch('cove:command-stop-agent')
        },
        // The iOS Simulator is Mac-only (Xcode): not offered elsewhere.
        ...(isMac
          ? [
              {
                id: 'cmd.open-simulator',
                label: 'Open simulator',
                run: () => dispatch('cove:command-open-simulator')
              }
            ]
          : []),
        {
          id: 'cmd.toggle-terminal',
          label: 'Toggle terminal',
          keywords: 'shell command line zsh bash console',
          run: () => dispatch('cove:command-toggle-terminal')
        },
        {
          id: 'cmd.toggle-board',
          label: 'Toggle todo board',
          keywords: 'todo tasks',
          run: () => dispatch('cove:command-toggle-board')
        },
        {
          id: 'cmd.show-contacts',
          label: 'Show contacts',
          keywords: 'people crm outreach follow up',
          run: () =>
            window.dispatchEvent(new CustomEvent('cove:app-pane', { detail: { pane: 'contacts' } }))
        },
        // Out of the lists, kept whole (lib/archived.ts); the toast offers Undo.
        currentArchived
          ? {
              id: 'cmd.unarchive-chat',
              label: 'Unarchive chat',
              keywords: 'restore bring back archive',
              run: () => void window.cove.chatArchive([currentChatId], false)
            }
          : {
              id: 'cmd.archive-chat',
              label: 'Archive chat',
              keywords: 'hide put away tidy',
              run: () => void window.cove.chatArchive([currentChatId], true)
            }
      )
    }
    return items
  }, [currentWorkspace, currentChatId, currentArchived])

  // "Remove Conductor", one per project that has one (the project on screen first): found by a
  // search, not listed while the box is empty.
  const conductorCommands = useMemo<PaletteItem[]>(
    () =>
      [...directory]
        .sort(
          (a, b) =>
            Number(b.workspaceId === currentWorkspace?.id) -
            Number(a.workspaceId === currentWorkspace?.id)
        )
        .map((c) => ({
          id: `cmd.remove-conductor.${c.workspaceId}`,
          label: 'Remove Conductor',
          subtitle: c.name,
          keywords: `delete turn off stop end disable conductor ${c.name}`,
          workspace: wsById.get(c.workspaceId),
          run: () => askRemoveConductor(c.workspaceId)
        }))
        .concat(
          // "Start Conductor", one per folder project without one (the project on screen first).
          folderProjects(tree)
            .filter((p) => !conductorOf.has(p.id))
            .sort(
              (a, b) =>
                Number(b.id === currentWorkspace?.id) - Number(a.id === currentWorkspace?.id)
            )
            .map((p) => ({
              id: `cmd.start-conductor.${p.id}`,
              label: 'Start Conductor',
              subtitle: p.name,
              keywords: `new begin team agents orchestrate conductor ${p.name}`,
              workspace: wsById.get(p.id),
              run: () => askStartConductor(p.id)
            }))
        )
        .concat(
          // "Archive project", one per project (the one on screen first). Main refuses while
          // something in it runs and the toast says why; otherwise the toast offers Undo.
          tree
            .flatMap((g) => g.workspaces)
            .filter((w) => w.id !== '__desktop_chat__')
            .sort(
              (a, b) =>
                Number(b.id === currentWorkspace?.id) - Number(a.id === currentWorkspace?.id)
            )
            .map((w) => ({
              id: `cmd.archive-project.${w.id}`,
              label: 'Archive project',
              subtitle: w.name,
              keywords: `hide put away tidy remove project ${w.name}`,
              workspace: wsById.get(w.id),
              run: () => void window.cove.projectArchive(w.id, true)
            }))
        ),
    [directory, conductorOf, currentWorkspace, wsById, tree]
  )

  // The person's own apps, and the way to a new one.
  const apps = useUserApps((s) => s.apps)
  const appChats = useMemo(() => new Set(apps.map((a) => a.chatId)), [apps])
  const appItems = useMemo<PaletteItem[]>(
    () => [
      ...apps.map((a) => ({
        id: `app.${a.id}`,
        label: a.name,
        subtitle: 'Your agent',
        app: a,
        run: () => openApp(a.id)
      })),
      {
        id: 'app.get',
        label: 'Agents',
        was: 'Apps',
        subtitle: 'The agent store: yours, ready ones to get, and one somebody sent you',
        keywords: 'apps app agents agent store your add get meetings follow-ups report research bills send receive',
        run: showApps
      },
      {
        id: 'app.new',
        label: 'Create an agent…',
        subtitle: 'Say what it should do, and it is built for you',
        keywords: 'make new create build an app agent tool',
        run: askNewApp
      }
    ],
    [apps]
  )

  const navigateCommands = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = []
    if (currentWorkspace) {
      items.push(
        {
          id: 'nav.files',
          label: 'Files',
          run: () => useStore.getState().toggleFiles(currentWorkspace.id)
        },
        {
          id: 'nav.browser',
          label: 'Browser',
          run: () => useStore.getState().toggleBrowser(currentWorkspace.id)
        }
      )
    }
    items.push(
      {
        id: 'nav.archived',
        label: 'Archived',
        keywords: 'archive archived chats projects hidden old',
        run: () => dispatch('cove:open-archived')
      },
      {
        id: 'nav.settings',
        label: 'Settings',
        shortcut: '⌘,',
        run: () => dispatch('cove:open-settings')
      },
      {
        id: 'nav.shortcuts',
        label: 'Keyboard shortcuts',
        shortcut: '⌘/',
        run: () => dispatch('cove:show-shortcuts')
      },
      {
        id: 'cmd.diagnose',
        label: 'Diagnose Superagent',
        subtitle: 'Reads the logs and finds what went wrong',
        keywords: 'bug report triage issue crash freeze logs',
        run: () => void window.cove.diagnoseOpen()
      },
      {
        id: 'chat.incognito',
        label: 'New incognito chat',
        run: () =>
          window.dispatchEvent(new CustomEvent('cove:new-chat', { detail: { incognito: true } }))
      },
      {
        id: 'nav.browser-history',
        label: 'Browser history',
        shortcut: keyLabel('⌘Y'),
        keywords: 'visited pages websites recent clear',
        agentOff: true,
        run: () => openBrowserLibrary('history')
      },
      {
        id: 'nav.bookmarks',
        label: 'Bookmarks',
        shortcut: keyLabel('⌥⌘B'),
        keywords: 'favorites favourites saved pages websites browser star',
        agentOff: true,
        run: () => openBrowserLibrary('bookmarks')
      },
      {
        id: 'nav.prompts',
        label: 'Prompt library',
        shortcut: LIBRARY_KEYS,
        keywords: 'prompts templates snippets reuse insert saved',
        run: () => openPromptLibrary()
      },
      {
        id: 'cmd.save-prompt',
        label: 'Save message to the prompt library',
        subtitle: 'Keeps what is in the message box, to use it again',
        keywords: 'new add prompt template keep',
        run: () => openPromptLibrary({ save: 'box' })
      },
      { id: 'nav.skills', label: 'Skills', run: () => dispatch('cove:open-skills') },
      { id: 'nav.routines', label: 'Routines', run: () => dispatch('cove:open-routines') },
      { id: 'nav.computer', label: 'Computer', run: () => dispatch('cove:open-computer') },
      {
        id: 'nav.statistics',
        label: 'Statistics',
        keywords: 'dashboard stats usage tokens activity streak',
        run: () => dispatch('cove:open-dashboard')
      }
    )
    return items
  }, [currentWorkspace])

  // Recency for "Recent": chats carry their own updatedAt; a project's is the
  // newest of its own chats, so an active-but-chatless project never outranks
  // one you were just in.
  const projectRecency = useMemo(() => {
    const m = new Map<string, number>()
    for (const c of allChats) m.set(c.workspaceId, Math.max(m.get(c.workspaceId) ?? 0, c.updatedAt))
    return m
  }, [allChats])

  const needsYou = useMemo(() => needsYouAgents(directory).slice(0, 6), [directory])

  const recentItems = useMemo<PaletteItem[]>(() => {
    const leading = new Set(needsYou.map((h) => h.agent.chatId))
    // A Conductor the Conductors section lists anyway is not repeated here.
    const listed = directory.length <= MAX_CONDUCTORS
    const chatEntries = allChats
      .filter(
        (c) =>
          !appChats.has(c.id) &&
          !leading.has(c.id) && !(listed && mainChats.has(c.id)) && c.archivedAt == null
      )
      .map((c) => {
        // An agent or a Conductor you were just in comes back as itself.
        const hit = agentByChat.get(c.id)
        const main = mainChats.get(c.id)
        const item: PaletteItem = hit
          ? agentItem(hit, 'recent')
          : main
            ? conductorItem(main, 'recent')
            : {
                id: `recent.chat.${c.id}`,
                label: c.title || 'New chat',
                subtitle: projectNames.get(c.workspaceId) ?? 'Chat',
                workspace: wsById.get(c.workspaceId),
                thenType: true,
                run: () => openChat(c.workspaceId, c.id),
                beside: canSplit(c.workspaceId)
                  ? () => void useStore.getState().openBeside(c.workspaceId, c.id)
                  : undefined,
                tile: canSplit(c.workspaceId) ? { ws: c.workspaceId, chat: c.id } : undefined
              }
        return { updatedAt: c.updatedAt, item }
      })
    const projectEntries = workspaces
      .filter((w) => projectRecency.has(w.id))
      .map((w) => ({
        updatedAt: projectRecency.get(w.id)!,
        item: {
          id: `recent.project.${w.id}`,
          label: w.name,
          subtitle: 'Project',
          workspace: w,
          thenType: true,
          run: () => useStore.getState().setActive(w.id),
          tile: projectTile(w.id)
        } as PaletteItem
      }))
    return [...chatEntries, ...projectEntries]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 6)
      .map((e) => e.item)
  }, [
    allChats,
    workspaces,
    projectRecency,
    projectNames,
    canSplit,
    openChat,
    projectTile,
    agentByChat,
    mainChats,
    agentItem,
    conductorItem,
    needsYou,
    directory,
    wsById,
    appChats
  ])

  // Prompts set aside with ⌘S, in every chat: picking one opens its chat with
  // the prompt back in the box. Read when the palette opens (they live in storage).
  const savedItems = useMemo<PaletteItem[]>(() => {
    if (!open) return []
    const chatById = new Map(allChats.map((c) => [c.id, c]))
    return allSaved().flatMap(({ chatId, prompt }) => {
      const c = chatById.get(chatId)
      if (!c) return []
      return [
        {
          id: `saved.${chatId}.${prompt.id}`,
          label: prompt.text.length > 90 ? prompt.text.slice(0, 89) + '…' : prompt.text,
          subtitle: `Saved · ${c.title || 'New chat'}`,
          keywords: `saved for later ${prompt.text}`,
          workspace: wsById.get(c.workspaceId),
          thenType: true,
          run: () => {
            openChat(c.workspaceId, c.id)
            // Its chat may still be mounting: ask a few times.
            let tries = 0
            const ask = (): void => {
              window.dispatchEvent(
                new CustomEvent('cove:use-saved-prompt', { detail: { chatId, id: prompt.id } })
              )
              if (++tries < 4 && readSaved(chatId).some((p) => p.id === prompt.id))
                setTimeout(ask, 250)
            }
            setTimeout(ask, 120)
          }
        } as PaletteItem
      ]
    })
  }, [open, allChats, wsById, openChat])

  // The prompt library (every project): found by name or words, picking one puts it in the message
  // box. Listed only for a search; the library itself is one row under Navigate.
  const library = useLibrary(open)
  const promptItems = useCallback(
    (q: string): PaletteItem[] =>
      searchLibrary(library, q)
        .slice(0, 5)
        .map((p) => ({
          id: `prompt.${p.id}`,
          label: p.name,
          subtitle: 'Prompt',
          verb: 'Insert',
          run: () => insertFromLibrary(p)
        })),
    [library]
  )

  // Everything else, for search — a project or chat you haven't touched recently
  // still has to be reachable by typing its name. Agents and Conductors have their own sections.
  const searchableItems = useMemo<PaletteItem[]>(() => {
    const projects = workspaces.map((w) => ({
      id: `project.${w.id}`,
      label: w.name,
      subtitle: 'Project',
      workspace: w,
      thenType: true,
      run: () => useStore.getState().setActive(w.id),
      tile: projectTile(w.id)
    }))
    const chatItems = allChats
      .filter((c) => !appChats.has(c.id) && !c.conductorParentId && !agentByChat.has(c.id) && !mainChats.has(c.id))
      .map((c) => ({
        id: `chat.${c.id}`,
        label: c.title || 'New chat',
        // Archived chats are still found by name, and say so.
        subtitle:
          (c.archivedAt != null ? 'Archived · ' : '') +
          (projectNames.get(c.workspaceId) ?? 'Chat'),
        keywords: c.archivedAt != null ? 'archived' : undefined,
        workspace: wsById.get(c.workspaceId),
        thenType: true,
        run: () => openChat(c.workspaceId, c.id),
        beside: canSplit(c.workspaceId)
          ? () => void useStore.getState().openBeside(c.workspaceId, c.id)
          : undefined,
        tile: canSplit(c.workspaceId) ? { ws: c.workspaceId, chat: c.id } : undefined
      }))
    // Other workspaces' projects and chats come after this one's: a tie goes to the one on screen.
    const awayProjects = elsewhere.projects.map((p) => ({
      id: `away.project.${p.id}`,
      label: p.name,
      subtitle: `Project · ${p.spaceName}`,
      keywords: p.spaceName,
      workspace: parkedById.get(p.id),
      thenType: true,
      run: () => void openElsewhere(p.id, p.spaceId)
    }))
    const awayNames = new Map(elsewhere.projects.map((p) => [p.id, p.name]))
    const awayChats = elsewhere.chats
      .filter((c) => !c.conductorParentId && !agentByChat.has(c.id) && !mainChats.has(c.id))
      .map((c) => ({
        id: `away.chat.${c.id}`,
        label: c.title || 'New chat',
        subtitle: `${awayNames.get(c.workspaceId) ?? 'Chat'} · ${c.spaceName}`,
        keywords: awayNames.get(c.workspaceId),
        workspace: parkedById.get(c.workspaceId),
        thenType: true,
        run: () => void openElsewhere(c.workspaceId, c.spaceId, c.id)
      }))
    return [
      ...appItems,
      ...currentChatCommands,
      ...navigateCommands,
      ...conductorCommands,
      ...projects,
      ...chatItems,
      ...savedItems,
      ...awayProjects,
      ...awayChats
    ]
  }, [
    appItems,
    appChats,
    elsewhere,
    parkedById,
    openElsewhere,
    savedItems,
    currentChatCommands,
    navigateCommands,
    conductorCommands,
    workspaces,
    allChats,
    projectNames,
    canSplit,
    openChat,
    projectTile,
    agentByChat,
    mainChats,
    wsById
  ])

  const groups = useMemo<Group[]>(() => {
    const q = query.trim()
    // Ask mode: the first row sends to that Conductor; its agents follow, to jump to instead.
    const scoped = scope ? conductorOf.get(scope) : undefined
    if (scoped) {
      const { open: live, closed } = searchAgents([scoped], q)
      const agents = q ? live : [...live].sort((a, b) => b.agent.updatedAt - a.agent.updatedAt)
      return [
        { title: 'Ask', items: [sendItem(scoped, q)] },
        { title: CONDUCTOR_AGENTS, items: agents.slice(0, MAX_AGENTS).map((h) => agentItem(h, 'scope')) },
        {
          title: 'Closed Conductor agents',
          items: q ? closed.slice(0, MAX_CLOSED).map((h) => agentItem(h, 'scope-closed')) : []
        }
      ].filter((g) => g.items.length > 0)
    }
    if (!q) {
      return [
        { title: 'Needs you', items: needsYou.map((h) => agentItem(h, 'needs')) },
        { title: 'Recent', items: recentItems },
        {
          title: 'Conductors',
          items: directory.slice(0, MAX_CONDUCTORS).map((c) => conductorItem(c, 'conductors'))
        },
        { title: 'Your agents', items: [...appItems.slice(0, -2).slice(0, 6), ...appItems.slice(-2)] },
        { title: 'Saved for later', items: savedItems.slice(0, 5) },
        { title: 'Current chat', items: currentChatCommands },
        { title: 'Navigate', items: navigateCommands }
      ].filter((g) => g.items.length > 0)
    }
    const conductors = directory
      .map((c) => ({ c, s: conductorScore(c, q) }))
      .filter((x): x is { c: PaletteConductor; s: number } => x.s != null)
      .sort((a, b) => b.s - a.s)
      .slice(0, 4)
    const { open: live, closed } = searchAgents(directory, q)
    const agents = live.slice(0, MAX_AGENTS)
    const found = fuzzyFilter(searchableItems, q, (i) => `${nameFor(i, q)} ${i.keywords ?? ''}`)
    const listedPages = new Set(
      found.slice(0, MAX_RESULTS).map((i) => PAGE_ACTIONS[i.id]).filter(Boolean)
    )
    const settingHits = paletteSettings(q, has).filter(
      (h) => h.setting || !listedPages.has(h.section)
    )
    // The settings count towards what is drawn.
    const rest = found.slice(0, MAX_RESULTS - settingHits.length)
    const prompts = promptItems(q)
    const shownClosed = closed.slice(0, MAX_CLOSED)
    const settingsScore = settingsSectionScore(settingHits, q, {
      closedTitles: shownClosed.map((h) => h.agent.title),
      actionKeywords: rest.filter((i) => /^(cmd|nav|app)\./.test(i.id)).map((i) => i.keywords ?? '')
    })
    const settings: Group = {
      title: 'Settings',
      items: settingHits.map(
        (h): PaletteItem => ({
          id: `setting.${h.key}`,
          label: h.title,
          subtitle: settingPlace(h),
          setting: h,
          run: () => openSetting(h)
        })
      )
    }
    // The main sections go in the order of their best match, so "settings" still leads
    // with Settings and "discve" with the agent; a Conductor named in the query comes first.
    const best = (s: number | undefined): number => s ?? -Infinity
    const ranked = [
      {
        g: { title: 'Conductors', items: conductors.map((x) => conductorItem(x.c, 'conductors')) },
        // A Conductor whose name holds the query leads (conductorSectionScore).
        s: best(
          conductors[0] ? (conductorSectionScore(conductors[0].c, q) ?? undefined) : undefined
        )
      },
      {
        g: { title: CONDUCTOR_AGENTS, items: agents.map((h) => agentItem(h, 'agents')) },
        s: best(
          agents[0]
            ? (agentScore(agents[0].agent, agents[0].conductor.name, q) ?? undefined)
            : undefined
        )
      },
      {
        g: { title: 'Results', items: rest },
        s: best(rest[0] ? plainScore(rest[0], q) : undefined)
      },
      {
        // Named like the query: ranked with the rest. Found only by its text: after them.
        g: { title: 'Prompts', items: prompts },
        s: prompts[0]?.label.toLowerCase().includes(q.toLowerCase()) ? plainScore(prompts[0], q) : 0
      },
      // Among the ranked ones, unless it has to stand below what they do not score.
      { g: settings, s: settingsScore ?? 0 }
    ]
      .filter((x) => x.g.items.length > 0 && (x.g !== settings || settingsScore != null))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.g)
    // Asking a Conductor is always one row away: the project on screen's, else the best match's.
    const askTarget =
      (currentWorkspace && conductorOf.get(currentWorkspace.id)) ??
      conductors[0]?.c ??
      agents[0]?.conductor ??
      (directory.length === 1 ? directory[0] : undefined)
    return [
      ...ranked,
      {
        title: 'Closed Conductor agents',
        items: shownClosed.map((h) => agentItem(h, 'closed'))
      },
      ...(settingsScore == null ? [settings] : []),
      { title: 'Ask', items: askTarget ? [sendItem(askTarget, q)] : [] }
    ].filter((g) => g.items.length > 0)
  }, [
    query,
    scope,
    conductorOf,
    directory,
    needsYou,
    recentItems,
    savedItems,
    appItems,
    promptItems,
    currentChatCommands,
    navigateCommands,
    searchableItems,
    agentItem,
    conductorItem,
    sendItem,
    currentWorkspace,
    has
  ])

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups])
  // Each row's place in the keyboard order, without searching the list per row.
  const indexOf = useMemo(() => new Map(flat.map((item, i) => [item, i])), [flat])
  // Clamped at read time rather than written back with setState-in-an-effect:
  // the list shrinks on every keystroke that narrows the results, and state
  // that chases a derived value one render behind is exactly what a plain
  // derivation avoids.
  const activeIndex = flat.length === 0 ? 0 : Math.min(selected, flat.length - 1)
  const active = flat[activeIndex]
  // Every id pill in the list one width, so the titles after them line up.
  const refWidth = useMemo(
    () => refColumn(flat.flatMap((i) => (i.hit ? [i.hit.agent] : []))),
    [flat]
  )

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-idx="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  if (!open) return null

  const run = (item: PaletteItem, how: 'open' | 'beside' | 'conductor' = 'open'): void => {
    if (item.send && !item.send.text.trim()) {
      inputRef.current?.focus()
      return
    }
    if (how === 'beside' && item.beside) item.beside()
    else if (how === 'conductor' && item.toConductor) item.toConductor()
    else item.run()
    onClose()
    if (item.thenType) focusComposerSoon()
  }
  const askIn = (item: PaletteItem | undefined): boolean => {
    if (!item?.askScope || !conductorOf.has(item.askScope) || item.send) return false
    setScope(item.askScope)
    setQuery('')
    setSelected(0)
    inputRef.current?.focus()
    return true
  }
  const scoped = scope ? conductorOf.get(scope) : undefined

  return createPortal(
    <div
      className="cmdk-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div ref={panelRef} className="cmdk-panel" data-mode={scoped ? 'ask' : undefined}>
        <div className="cmdk-field">
          {scoped && (
            <button
              type="button"
              className="cmdk-scope"
              data-testid="cmdk-scope"
              title="Leave: ⌫ on an empty box, or Esc"
              onClick={() => {
                setScope(null)
                inputRef.current?.focus()
              }}
            >
              <ConductorMark />
              <span>{scoped.name}</span>
            </button>
          )}
          <input
            ref={inputRef}
            // Focused as it mounts, so a key typed straight after ⌘K lands here;
            // the effect's frame-late focus alone lost the first keystroke.
            autoFocus
            className="cmdk-input"
            placeholder={
              scoped
                ? `Ask the ${scoped.name} Conductor…`
                : 'Search projects, Conductors, agents and commands…'
            }
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setSelected(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSelected(Math.min(activeIndex + 1, flat.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSelected(Math.max(activeIndex - 1, 0))
              } else if (e.key === 'Tab' && !e.shiftKey) {
                if (askIn(active)) e.preventDefault()
              } else if (e.key === 'Backspace' && scoped && !query) {
                e.preventDefault()
                setScope(null)
                setSelected(0)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                if (active) run(active, cmdKey(e) ? 'beside' : e.altKey ? 'conductor' : 'open')
              }
            }}
          />
        </div>
        <div className="cmdk-list" ref={listRef} style={refWidth}>
          {flat.length === 0 && <div className="cmdk-empty">No matches</div>}
          {groups.map((g) => (
            <div className="cmdk-section" key={g.title} data-section={g.title}>
              <div className="cmdk-section-label">{g.title}</div>
              {g.items.map((item) => {
                const idx = indexOf.get(item) ?? -1
                const kind = item.send
                  ? 'send'
                  : item.hit
                    ? 'agent'
                    : item.conductor
                      ? 'conductor'
                      : undefined
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-idx={idx}
                    data-kind={kind}
                    data-agent-off={item.agentOff ? '' : undefined}
                    className={`cmdk-item${idx === activeIndex ? ' active' : ''}${kind ? ` cmdk-${kind}` : ''}${item.hit?.agent.state === 'closed' ? ' is-closed' : ''}`}
                    onMouseEnter={(e) => {
                      if (pointerLive) setSelected(idx)
                      else pointerAt.current = { x: e.clientX, y: e.clientY }
                    }}
                    onMouseMove={(e) => {
                      if (pointerSeen(e) || pointerLive) setSelected(idx)
                    }}
                    onClick={(e) =>
                      run(
                        item,
                        cmdKey(e)
                          ? 'beside'
                          : e.altKey
                            ? item.toConductor
                              ? 'conductor'
                              : 'beside'
                            : 'open'
                      )
                    }
                    onPointerDown={(e) => {
                      if (item.tile) dragOut(e, item.tile, onClose)
                    }}
                    title={
                      item.beside
                        ? '⌘↩ opens it beside the chat on screen · drag it onto the window for a split'
                        : item.tile
                          ? 'Drag it onto the window for a split'
                          : undefined
                    }
                  >
                    {kind === 'agent' && item.hit ? (
                      <AgentRow hit={item.hit} label={item.label} query={query} />
                    ) : kind === 'conductor' && item.conductor ? (
                      <ConductorRow c={item.conductor} ws={item.workspace} query={query} />
                    ) : kind === 'send' && item.send ? (
                      <SendRow
                        label={item.label}
                        text={item.send.text}
                        ws={item.workspace}
                        c={item.send.conductor}
                      />
                    ) : (
                      <>
                        {item.app && <AppTile app={item.app} />}
                        {item.setting && <SettingMark hit={item.setting} />}
                        {item.workspace && <PaletteIcon ws={item.workspace} />}
                        <span className="cmdk-item-label">
                          {item.setting ? (
                            <MatchText text={item.label} query={query} />
                          ) : (
                            item.label
                          )}
                        </span>
                        {item.subtitle && (
                          <span className="cmdk-item-subtitle">{item.subtitle}</span>
                        )}
                        {item.shortcut && (
                          <span className="cmdk-item-shortcut">{keyLabel(item.shortcut)}</span>
                        )}
                      </>
                    )}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <Footer item={active} query={query} run={run} ask={askIn} />
      </div>
    </div>,
    document.body
  )
}

/** What ↩ and its siblings do on the selected row, said once at the bottom (and clickable). */
function Footer({
  item,
  query,
  run,
  ask
}: {
  item: PaletteItem | undefined
  query: string
  run: (item: PaletteItem, how?: 'open' | 'beside' | 'conductor') => void
  ask: (item: PaletteItem | undefined) => boolean
}): React.JSX.Element {
  const acts: { label: string; keys: string; on: () => void; testid: string }[] = []
  if (item) {
    if (item.send)
      acts.push({ label: 'Send', keys: '↩', on: () => run(item), testid: 'cmdk-act-send' })
    else {
      acts.push({
        label: item.verb ?? 'Open',
        keys: '↩',
        on: () => run(item),
        testid: 'cmdk-act-open'
      })
      if (item.beside)
        acts.push({
          label: 'Beside',
          keys: '⌘↩',
          on: () => run(item, 'beside'),
          testid: 'cmdk-act-beside'
        })
      if (item.toConductor)
        acts.push({
          label: 'Conductor',
          keys: '⌥↩',
          on: () => run(item, 'conductor'),
          testid: 'cmdk-act-conductor'
        })
      if (item.askScope)
        acts.push({
          label: 'Ask Conductor',
          keys: '⇥',
          on: () => void ask(item),
          testid: 'cmdk-act-ask'
        })
    }
  }
  return (
    <div className="cmdk-foot">
      <span className="cmdk-foot-what">
        {item?.send
          ? 'Sends it to the Conductor, as if typed in its chat'
          : item?.setting
            ? matchingLine(item.setting.desc, query)
            : item?.hit
              ? 'Conductor agent'
              : item?.conductor
                ? 'Conductor'
                : ''}
      </span>
      {acts.map((a) => (
        <button
          key={a.label}
          type="button"
          className="cmdk-act"
          data-testid={a.testid}
          onMouseDown={(e) => e.preventDefault()}
          onClick={a.on}
        >
          {a.label}
          <kbd>{keyLabel(a.keys)}</kbd>
        </button>
      ))}
    </div>
  )
}

/** A setting's own icon, or its page's. */
function SettingMark({ hit }: { hit: SearchHit }): React.JSX.Element {
  return (
    <span className="cmdk-item-icon cmdk-setting-icon">
      {hit.setting ? (
        <SettingIcon name={settingDef(hit.setting).icon} />
      ) : (
        <NavIcon id={hit.section} />
      )}
    </span>
  )
}

/** An agent: topic icon, id pill, title, "Conductor › project", and its state as the list shows it. */
function AgentRow({
  hit,
  label,
  query
}: {
  hit: AgentHit
  label: string
  query: string
}): React.JSX.Element {
  const a = hit.agent
  const st = { status: 'idle' as const, state: a.state, stateWhy: a.why }
  // A finished review says what it found ("Reviewed · problems found"), never a green Done.
  const reviewed = a.state === 'done' ? reviewedLabel(a.why) : null
  return (
    <>
      <span className="cmdk-agent-icon">
        <AgentIcon topic={a.icon} size={20} named={false} />
        {(a.state === 'working' || a.state === 'needs-you') && (
          <i className={`cmdk-dot ${a.state}`} aria-hidden="true" />
        )}
      </span>
      <AgentRef s={{ ...a, summary: '', status: 'idle' }} className="cmdk-ref" />
      <span className="cmdk-item-label">
        <MatchText text={label} query={query} />
      </span>
      <span className="cmdk-where">
        <ConductorMark />
        Conductor<span className="cmdk-sep">›</span>
        {hit.conductor.name}
      </span>
      <span
        className={`cd-pill cmdk-state ${stateTone(st)}`}
        title={reviewed ?? (a.why ? `${STATE_WORD[a.state]} · ${a.why}` : undefined)}
      >
        <i />
        {isUntested(a.why) && reviewed ? 'Not tested' : reviewed ? 'Reviewed' : STATE_WORD[a.state]}
      </span>
    </>
  )
}

/** A Conductor: its project's tile, its name, a "Conductor" badge, and how its agents stand. */
function ConductorRow({
  c,
  ws,
  query
}: {
  c: PaletteConductor
  ws?: Workspace
  query: string
}): React.JSX.Element {
  const line = conductorLine(c)
  return (
    <>
      <ConductorTile ws={ws} c={c} />
      <span className="cmdk-item-label">
        <MatchText text={c.name} query={query} />
      </span>
      <span className="cmdk-badge">
        <ConductorMark />
        Conductor
      </span>
      <span className={`cmdk-cstate ${line.tone}`}>{line.text}</span>
    </>
  )
}

/** The ask mode's first row: what goes to which Conductor. */
function SendRow({
  label,
  text,
  ws,
  c
}: {
  label: string
  text: string
  ws?: Workspace
  c?: PaletteConductor
}): React.JSX.Element {
  return (
    <>
      <ConductorTile ws={ws} c={c} />
      <span className="cmdk-item-label">{label}</span>
      <span className="cmdk-send-text">{text.trim() ? `“${text.trim()}”` : 'Type a message'}</span>
    </>
  )
}

/** A Conductor's project tile. A project of another Space is not in the window's tree: the
 *  directory's own path and kind draw its icon, never the generic folder. */
function ConductorTile({ ws, c }: { ws?: Workspace; c?: PaletteConductor }): React.JSX.Element {
  const id = ws?.id ?? c?.workspaceId ?? ''
  const path = ws?.path ?? c?.path ?? ''
  const kind = ws?.kind ?? c?.kind ?? ''
  const icon = useProjectIcon(id, path, kind || 'folder')
  return <ProjectTile icon={icon} kind={kind} className="cmdk-ptile" />
}

/** The Conductor's mark, as the sidebar draws it: a root with three agents branching off it. */
function ConductorMark(): React.JSX.Element {
  return (
    <svg className="cmdk-mark" width="11" height="11" viewBox="0 0 12 12" aria-hidden>
      <circle cx="2.4" cy="6" r="1.7" fill="currentColor" />
      <path
        d="M4.1 6h1.4M5.5 6c0-2.6 1-3.4 3.2-3.4M5.5 6c0 2.6 1 3.4 3.2 3.4M5.5 6h3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      <circle cx="10.1" cy="2.6" r="1.1" fill="currentColor" />
      <circle cx="10.1" cy="6" r="1.1" fill="currentColor" />
      <circle cx="10.1" cy="9.4" r="1.1" fill="currentColor" />
    </svg>
  )
}

/** A project's icon, as the sidebar draws it: the app icon or favicon found in
 *  its folder, a browser tab's favicon, or the kind glyph. */
function PaletteIcon({ ws }: { ws: Workspace }): React.JSX.Element {
  const icon = useProjectIcon(ws.id, ws.path, ws.kind)
  const favicon = ws.kind === 'browser' ? localStorage.getItem(`favicon:${ws.id}`) : null
  return (
    <span className="cmdk-item-icon">
      {favicon ? (
        <img className="sidebar-favicon" src={favicon} alt="" />
      ) : (
        <ProjectIcon icon={icon} kind={ws.kind} size={16} />
      )}
    </span>
  )
}
