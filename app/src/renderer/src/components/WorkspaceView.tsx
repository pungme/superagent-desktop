import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../state'
import { useMountedChats } from '../hooks/useMountedChats'
import { ErrorBoundary } from './ErrorBoundary'
import { ChatDesk, type DeskTile } from './ChatDesk'
import type { Workspace } from '../../../preload'
import {
  isComposer,
  isEditable,
  isEmptyComposer,
  overlayOpen,
  plain as noMods
} from '../lib/keyboard'

/** A conversation of this project in a window of the split, and where it sits. */
export interface WorkspaceTile extends DeskTile {
  chatId: string
}

/**
 * A project: its conversations, each on its own desk (ChatDesk).
 *
 * The desks are one stable list keyed by conversation, so showing a chat,
 * hiding it, or moving it between the windows of a split never remounts it —
 * a chat's agent lives inside its mounted <EasyChat>, and remounting stops it.
 *
 * Without `tiles` this is the one-conversation view it always was: the active
 * chat fills the project, the last few and any busy ones stay mounted, hidden.
 * With `tiles` (split view) every chat of this project that is in the split is
 * placed at its window's rectangle, and the rest stay mounted, hidden.
 */
export function WorkspaceView({
  ws,
  visible = true,
  tiles,
  plain = false
}: {
  ws: Workspace
  visible?: boolean
  tiles?: WorkspaceTile[]
  /** The home of loose chats: no project toolbar when one fills the page. */
  plain?: boolean
}): React.JSX.Element {
  const activeChatId = useStore((s) => s.activeChatId[ws.id])
  const chats = useStore((s) => s.chats[ws.id])
  const loadChats = useStore((s) => s.loadChats)
  useEffect(() => {
    loadChats(ws.id)
  }, [ws.id, loadChats])

  // A browser project needs a conversation to own its browser pane. Code-folder
  // projects are allowed to remain empty until the user explicitly starts a
  // chat; creating one merely because the folder became active produced the
  // unwanted nested "New chat / no branch yet" row.
  const newChat = useStore((s) => s.newChat)
  const chatsLoaded = chats !== undefined
  useEffect(() => {
    if (ws.kind !== 'browser' || !chatsLoaded || (chats?.length ?? 0) > 0) return
    void newChat(ws.id)
  }, [ws.kind, chatsLoaded, chats?.length, ws.id, newChat])

  // The on-screen chat, the last few you were in, and any still busy stay
  // mounted — unmounting one stops its agent. See useMountedChats.
  const recent = useMountedChats(chats, activeChatId)
  const tileOf = useMemo(() => new Map((tiles ?? []).map((t) => [t.chatId, t])), [tiles])
  // An agent opened inside this project's Conductor: its own desk, placed over the panel's slot.
  const dockAll = useStore((s) => s.dock)
  const dock =
    dockAll && dockAll.ws === ws.id && !tiles && visible && dockAll.chatId !== activeChatId
      ? dockAll
      : null
  const setDockFocused = useStore((s) => s.setDockFocused)
  // The same object while the slot holds still, so the docked desk (memoized) renders only when
  // it moves.
  const dockRect = dock?.rect
  const dockProp = useMemo(() => (dockRect ? { rect: dockRect } : undefined), [dockRect])
  // The agents last opened in the Conductor stay mounted too, as the last few chats you were in
  // do: switching to another agent must not stop this one's session.
  const [dockedRecent, setDockedRecent] = useState<string[]>([])
  const dockedNow = dockAll && dockAll.ws === ws.id ? dockAll.chatId : null
  if (dockedNow && dockedRecent[0] !== dockedNow) {
    setDockedRecent([dockedNow, ...dockedRecent.filter((id) => id !== dockedNow)].slice(0, 3))
  }
  // Main of a Conductor the sidebar warmed: mounted hidden, so the first click on it is a switch.
  const warm = useStore((s) => s.warmChat[ws.id])
  const mounted = useMemo(() => {
    const keep = new Set(recent.map((c) => c.id))
    if (warm) keep.add(warm)
    for (const id of tileOf.keys()) keep.add(id)
    for (const id of dockedRecent) keep.add(id)
    if (dock) keep.add(dock.chatId)
    return (chats ?? []).filter((c) => keep.has(c.id))
  }, [chats, recent, tileOf, dock, dockedRecent, warm])
  // Keys and paste go to the docked agent after a click in it, back to Main after a click outside.
  const dockId = dock?.chatId
  useEffect(() => {
    if (!dockId) return
    const on = (e: Event): void => {
      const t = e.target as Element | null
      // ⌘K, the prompt library and its messages lie over the window: using them is not a click
      // outside the agent.
      if (t?.closest?.('.cmdk-backdrop, .plib-toasts')) return
      setDockFocused(!!t?.closest?.(`[data-desk="${CSS.escape(dockId)}"]`))
    }
    document.addEventListener('pointerdown', on, true)
    document.addEventListener('focusin', on, true)
    return () => {
      document.removeEventListener('pointerdown', on, true)
      document.removeEventListener('focusin', on, true)
    }
  }, [dockId, setDockFocused])

  // The opened agent's page shown big (its mini browser clicked): a backdrop over the Conductor,
  // the docked desk itself becomes the modal (ChatDesk `big`). Esc, the ✕ or a click on the
  // backdrop brings the Conductor back as it was.
  const bigOn = useStore((s) => !!dock && s.dockBig === dock.chatId)
  useEffect(() => {
    if (!bigOn) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !noMods(e) || e.defaultPrevented || e.isComposing) return
      // A menu, the lightbox or a dialog in the chat closes first; typed text keeps its Esc.
      if (overlayOpen()) return
      const t = e.target
      if (isEditable(t) && !(isComposer(t) && isEmptyComposer(t))) return
      e.preventDefault()
      e.stopImmediatePropagation()
      useStore.getState().setDockBig(null)
    }
    window.addEventListener('keydown', onKey, true)
    // The page itself has the keyboard after a click in it: main catches Esc there.
    const bigChat = dock?.chatId
    window.cove.browserBig?.(bigChat ? `${ws.id}::${bigChat}` : null)
    const offEsc = window.cove.onBrowserBigEsc?.(() => useStore.getState().setDockBig(null))
    return () => {
      window.removeEventListener('keydown', onKey, true)
      offEsc?.()
      window.cove.browserBig?.(null)
    }
    // dock.chatId only changes with bigOn (a new agent clears dockBig).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bigOn, ws.id])

  // ONE shape whatever the mode: the keyed list, then the project desk slot.
  // Two different returns (a bare list for a split, list + slot otherwise) are
  // two different trees to React, and switching between them remounted every
  // chat — stopping its agent — each time a split opened or closed (2026-10-22).
  const shown = !tiles && mounted.some((c) => c.id === activeChatId)
  return (
    <>
      {bigOn && (
        <div
          className="dock-big-backdrop"
          data-testid="dock-big-backdrop"
          onPointerDown={() => useStore.getState().setDockBig(null)}
        />
      )}
      {mounted.map((c) => {
        if (tiles) {
          const t = tileOf.get(c.id)
          return (
            <ErrorBoundary key={c.id} scope="chat">
              <ChatDesk
                ws={ws}
                chatId={c.id}
                visible={visible && !!t}
                focused={visible && !!t?.focused}
                hidden={!t}
                tile={t}
                plain={plain}
              />
            </ErrorBoundary>
          )
        }
        const docked = dock?.chatId === c.id
        return (
          <ErrorBoundary key={c.id} scope="chat">
            <ChatDesk
              ws={ws}
              chatId={c.id}
              visible={visible && (c.id === activeChatId || docked)}
              focused={
                docked
                  ? !!dock?.focused
                  : visible && c.id === activeChatId && !(dock && dock.focused)
              }
              hidden={c.id !== activeChatId && !docked}
              plain={plain}
              dock={docked ? dockProp : undefined}
            />
          </ErrorBoundary>
        )
      })}
      {/* No conversation on screen yet (none chosen, none loaded, or a project
          without one): the desk still shows the toolbar, the browser of a
          browser project, and the way to start a chat. */}
      {!tiles && !shown ? (
        <ChatDesk key="__project" ws={ws} chatId={activeChatId} visible={visible} plain={plain} />
      ) : null}
    </>
  )
}
