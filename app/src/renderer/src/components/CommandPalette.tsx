import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore, useOverlayLock } from '../state'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { fuzzyFilter } from '../lib/fuzzy'
import { agentMatch, agentRef } from '../../../shared/conductor'
import { allSaved, readSaved } from '../lib/saved-prompts'
import { ProjectIcon } from './ProjectIcon'
import { askRemoveConductor } from '../lib/remove-conductor'
import { askStartConductor, folderProjects } from '../lib/start-surface'
import { useProjectIcon } from '../hooks/useProjectIcon'
import type { Workspace } from '../../../preload'
import type { SplitTile } from '../lib/split'
import { cancelChatDrag, finishChatDrag, moveChatDrag } from '../lib/split-drag'

/** The most results drawn for a query. */
const MAX_RESULTS = 50

interface PaletteItem {
  id: string
  label: string
  subtitle?: string
  shortcut?: string
  /** Extra text a query can match beyond the visible label. */
  keywords?: string
  /** A Conductor agent: found by its number or ticket key too ("142", "#142", "WD-299"). */
  agent?: { title: string; ticket: number | null }
  /** A project, or a chat's project: shown with that project's icon, the
   *  same one the sidebar shows, so you can tell results apart at a glance. */
  workspace?: Workspace
  /** This lands you in a conversation: put the cursor in its composer, so the
   *  next thing you do is type, not click. */
  thenType?: boolean
  run: () => void
  /** ⌘↩ on a chat: open it in a window beside the one on screen (split view). */
  beside?: () => void
  /** A chat, or a project's chat, can be dragged out onto the windows: a split. */
  tile?: SplitTile
}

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
  if (e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return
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

  const tree = useStore((s) => s.tree)
  const chats = useStore((s) => s.chats)
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId)
  const activeChatId = useStore((s) => s.activeChatId)

  useOverlayLock(open)
  useEscapeClose(onClose, open)

  // Reset when the palette opens — during render, not an effect: an effect's
  // setState runs a beat after the render that flipped `open`, so the very
  // first frame showed the previous session's leftover query and selection.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setQuery('')
      setSelected(0)
      setPointerLive(false)
    }
  }

  useEffect(() => {
    if (!open) return
    // A frame late: the portal has to be in the DOM first.
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  const workspaces = useMemo(() => tree.flatMap((g) => g.workspaces), [tree])
  const currentWorkspace = workspaces.find((w) => w.id === activeWorkspaceId)
  const currentChatId = activeWorkspaceId ? activeChatId[activeWorkspaceId] : undefined

  const allChats = useMemo(
    () =>
      Object.entries(chats).flatMap(([workspaceId, list]) =>
        list.map((c) => ({ ...c, workspaceId }))
      ),
    [chats]
  )

  const projectNames = useMemo(() => {
    const m = new Map<string, string>()
    for (const w of workspaces) m.set(w.id, w.name)
    return m
  }, [workspaces])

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
        {
          id: 'cmd.open-simulator',
          label: 'Open simulator',
          run: () => dispatch('cove:command-open-simulator')
        },
        {
          id: 'cmd.toggle-board',
          label: 'Toggle todo board',
          keywords: 'todo tasks',
          run: () => dispatch('cove:command-toggle-board')
        }
      )
    }
    return items
  }, [currentWorkspace, currentChatId])

  // "Remove Conductor", one per project that has one (the project on screen first): found by a
  // search, not listed while the box is empty.
  const [conductors, setConductors] = useState<{ workspaceId: string; name: string }[]>([])
  useEffect(() => {
    if (!open) return
    let alive = true
    void window.cove
      .conductorOverview()
      .then(
        (r) => alive && setConductors(r.map(({ workspaceId, name }) => ({ workspaceId, name })))
      )
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [open])
  const conductorCommands = useMemo<PaletteItem[]>(
    () =>
      [...conductors]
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
          workspace: workspaces.find((w) => w.id === c.workspaceId),
          run: () => askRemoveConductor(c.workspaceId)
        }))
        .concat(
          // "Start Conductor", one per folder project without one (the project on screen first).
          folderProjects(tree)
            .filter((p) => !conductors.some((c) => c.workspaceId === p.id))
            .sort(
              (a, b) =>
                Number(b.id === currentWorkspace?.id) - Number(a.id === currentWorkspace?.id)
            )
            .map((p) => ({
              id: `cmd.start-conductor.${p.id}`,
              label: 'Start Conductor',
              subtitle: p.name,
              keywords: `new begin team agents orchestrate conductor ${p.name}`,
              workspace: workspaces.find((w) => w.id === p.id),
              run: () => askStartConductor(p.id)
            }))
        ),
    [conductors, currentWorkspace, workspaces, tree]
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
        subtitle: 'Your agent reads the logs and finds what went wrong',
        keywords: 'bug report triage issue crash freeze logs',
        run: () => void window.cove.diagnoseOpen()
      },
      {
        id: 'chat.incognito',
        label: 'New incognito chat',
        run: () =>
          window.dispatchEvent(new CustomEvent('cove:new-chat', { detail: { incognito: true } }))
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

  const recentItems = useMemo<PaletteItem[]>(() => {
    const chatEntries = allChats.map((c) => ({
      updatedAt: c.updatedAt,
      item: {
        id: `recent.chat.${c.id}`,
        label: c.title || 'New chat',
        subtitle: projectNames.get(c.workspaceId) ?? 'Chat',
        workspace: workspaces.find((w) => w.id === c.workspaceId),
        thenType: true,
        run: () => openChat(c.workspaceId, c.id),
        beside: projectNames.has(c.workspaceId)
          ? () => void useStore.getState().openBeside(c.workspaceId, c.id)
          : undefined,
        tile: projectNames.has(c.workspaceId) ? { ws: c.workspaceId, chat: c.id } : undefined
      } as PaletteItem
    }))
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
  }, [allChats, workspaces, projectRecency, projectNames, openChat, projectTile])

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
          workspace: workspaces.find((w) => w.id === c.workspaceId),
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
  }, [open, allChats, workspaces, openChat])

  // Everything, for search — a project or chat you haven't touched recently
  // still has to be reachable by typing its name.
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
    const chatItems = allChats.map((c) => ({
      id: `chat.${c.id}`,
      label: c.title || 'New chat',
      subtitle:
        c.conductorParentId && c.ticketNumber != null
          ? `${agentRef({ title: c.title ?? '', ticket: c.ticketNumber })} · ${projectNames.get(c.workspaceId) ?? 'Agent'}`
          : (projectNames.get(c.workspaceId) ?? 'Chat'),
      agent:
        c.conductorParentId && c.ticketNumber != null
          ? { title: c.title ?? '', ticket: c.ticketNumber }
          : undefined,
      workspace: workspaces.find((w) => w.id === c.workspaceId),
      thenType: true,
      run: () => openChat(c.workspaceId, c.id),
      beside: projectNames.has(c.workspaceId)
        ? () => void useStore.getState().openBeside(c.workspaceId, c.id)
        : undefined,
      tile: projectNames.has(c.workspaceId) ? { ws: c.workspaceId, chat: c.id } : undefined
    }))
    return [
      ...currentChatCommands,
      ...navigateCommands,
      ...conductorCommands,
      ...projects,
      ...chatItems,
      ...savedItems
    ]
  }, [
    savedItems,
    currentChatCommands,
    navigateCommands,
    conductorCommands,
    workspaces,
    allChats,
    projectNames,
    openChat,
    projectTile
  ])

  const groups = useMemo<Group[]>(() => {
    if (!query.trim()) {
      return [
        { title: 'Recent', items: recentItems },
        { title: 'Saved for later', items: savedItems.slice(0, 5) },
        { title: 'Current chat', items: currentChatCommands },
        { title: 'Navigate', items: navigateCommands }
      ].filter((g) => g.items.length > 0)
    }
    // An agent's number or ticket key ("142", "#142", "WD-299", "299") ranks first, best first.
    const byId = searchableItems
      .map((i) => ({ i, n: i.agent ? agentMatch({ ...i.agent, summary: '' }, query) : 0 }))
      .filter((x) => x.n >= 2)
      .sort((a, b) => b.n - a.n)
      .map((x) => x.i)
    const fuzzy = fuzzyFilter(searchableItems, query, (i) => `${i.label} ${i.keywords ?? ''}`)
    const ranked = [...byId, ...fuzzy.filter((i) => !byId.includes(i))]
    // The best matches only: a one-letter query matches hundreds of chats, and
    // drawing every one of them is what you waited for.
    return ranked.length ? [{ title: 'Results', items: ranked.slice(0, MAX_RESULTS) }] : []
  }, [query, recentItems, savedItems, currentChatCommands, navigateCommands, searchableItems])

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups])
  // Each row's place in the keyboard order, without searching the list per row.
  const indexOf = useMemo(() => new Map(flat.map((item, i) => [item, i])), [flat])
  // Clamped at read time rather than written back with setState-in-an-effect:
  // the list shrinks on every keystroke that narrows the results, and state
  // that chases a derived value one render behind is exactly what a plain
  // derivation avoids.
  const activeIndex = flat.length === 0 ? 0 : Math.min(selected, flat.length - 1)

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-idx="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  if (!open) return null

  const run = (item: PaletteItem, beside = false): void => {
    if (beside && item.beside) item.beside()
    else item.run()
    onClose()
    if (item.thenType) focusComposerSoon()
  }

  return createPortal(
    <div
      className="cmdk-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="cmdk-panel">
        <input
          ref={inputRef}
          // Focused as it mounts, so a key typed straight after ⌘K lands here;
          // the effect's frame-late focus alone lost the first keystroke.
          autoFocus
          className="cmdk-input"
          placeholder="Search projects, chats, and commands…"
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
            } else if (e.key === 'Enter') {
              e.preventDefault()
              const item = flat[activeIndex]
              if (item) run(item, e.metaKey)
            }
          }}
        />
        <div className="cmdk-list" ref={listRef}>
          {flat.length === 0 && <div className="cmdk-empty">No matches</div>}
          {groups.map((g) => (
            <div className="cmdk-section" key={g.title}>
              <div className="cmdk-section-label">{g.title}</div>
              {g.items.map((item) => {
                const idx = indexOf.get(item) ?? -1
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-idx={idx}
                    className={`cmdk-item${idx === activeIndex ? ' active' : ''}`}
                    onMouseEnter={(e) => {
                      if (pointerLive) setSelected(idx)
                      else pointerAt.current = { x: e.clientX, y: e.clientY }
                    }}
                    onMouseMove={(e) => {
                      if (pointerSeen(e) || pointerLive) setSelected(idx)
                    }}
                    onClick={(e) => run(item, e.metaKey || e.altKey)}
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
                    {item.workspace && <PaletteIcon ws={item.workspace} />}
                    <span className="cmdk-item-label">{item.label}</span>
                    {item.subtitle && <span className="cmdk-item-subtitle">{item.subtitle}</span>}
                    {item.shortcut && <span className="cmdk-item-shortcut">{item.shortcut}</span>}
                    {item.beside && idx === activeIndex && !item.shortcut && (
                      <span className="cmdk-item-shortcut">⌘↩ beside</span>
                    )}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body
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
