import { useStore, screenTile, isPendingBranch, isChatHomeWorkspace } from '../state'
import { dropPlan, type DropPlan, type SplitOrient, type SplitTile } from './split'

/**
 * Carrying a chat into split view: from the sidebar's list, or a window by its
 * handle. Pointer-based (not HTML drag and drop), so the sidebar's own drag —
 * which reorders chats — and a window's handle land through the same rules.
 * SplitLayer draws the preview and tells this module where the windows are.
 */

/**
 * Where the canvas is on screen and how to apply a drop there. Set by the one
 * mounted SplitLayer, so a drag that ends anywhere (the sidebar's list, a
 * window's handle) lands through the same rules.
 */
export const dropTarget: { rect: () => DOMRect | null } = { rect: () => null }

/** Where a chat dropped at this point (window coordinates) would go. */
export function planAt(tile: SplitTile, x: number, y: number): DropPlan {
  const box = dropTarget.rect()
  if (!box) return null
  const s = useStore.getState()
  const on = screenTile(s)
  const current: SplitTile[] = s.split?.tiles ?? (on ? [on] : [])
  // Nothing on screen (start screen, a project with no chat open): dropping opens it, whole.
  if (current.length === 0) {
    const x0 = x - box.left
    const y0 = y - box.top
    if (x0 < 0 || y0 < 0 || x0 > box.width || y0 > box.height) return null
    return { kind: 'insert', tiles: [tile], at: 0, orient: 'row' }
  }
  return dropPlan(
    current,
    s.split?.orient ?? 'row',
    tile,
    x - box.left,
    y - box.top,
    box.width,
    box.height
  )
}

/** A chat is being dragged toward the windows; `x`/`y` in window coordinates. */
export function moveChatDrag(tile: SplitTile, x: number, y: number): void {
  useStore.getState().setSplitDrag({ tile, x, y })
}

/** The drag ended here: open the chat where the preview showed. True when it landed. */
export function finishChatDrag(x: number, y: number): boolean {
  const s = useStore.getState()
  const d = s.splitDrag
  s.setSplitDrag(null)
  if (!d) return false
  const plan = planAt(d.tile, x, y)
  if (plan?.kind !== 'insert') return false
  if (d.tile.chat) {
    land(plan.tiles, plan.at, plan.orient)
    return true
  }
  // A project with no conversation yet: carrying it into a window is asking for one there.
  void folderChat(d.tile.ws).then((chat) => {
    if (!chat) return
    const tiles = plan.tiles.map((t, i) => (i === plan.at ? { ws: t.ws, chat } : t))
    land(tiles, plan.at, plan.orient)
  })
  return true
}

/** The plan's windows go on screen; one window alone is no split: that chat just opens. */
function land(tiles: SplitTile[], at: number, orient: SplitOrient): void {
  const st = useStore.getState()
  if (tiles.length < 2) {
    const t = tiles[at]
    if (!t) return
    openAlone(t.ws, t.chat)
  } else st.arrangeSplit(tiles, at, orient)
  focusComposerSoon()
}

/** Show one chat on its own, wherever it lives (a project, or Chats). */
export function openAlone(ws: string, chat: string): void {
  const st = useStore.getState()
  if (isChatHomeWorkspace(ws)) {
    st.selectChat(ws, chat)
    window.dispatchEvent(new CustomEvent('cove:open-chats'))
  } else {
    st.setActive(ws)
    st.selectChat(ws, chat)
  }
}

/**
 * The conversation in a project's folder, made if there is none (a project row carried into the
 * split before it ever had a chat: `chat` is '' on its tile). Asks the database, as openBranch
 * does, so a chat made a moment ago is never made twice.
 */
export async function folderChat(ws: string): Promise<string | null> {
  const isRoot = (c: { cwd?: string | null; pending?: number; id: string }, n: number): boolean =>
    !c.cwd && (!(c.pending === 1 || isPendingBranch(c.id)) || n === 1)
  // A Conductor's row carries its Main: ask main for it before taking a folder chat.
  const main = await window.cove.conductorGet?.(ws).catch(() => null)
  if (main?.chatId) return main.chatId
  let list = await window.cove.chatList(ws)
  let id = list.find((c) => isRoot(c, list.length))?.id ?? null
  if (!id) {
    id = await window.cove.chatCreate(ws)
    list = await window.cove.chatList(ws)
  }
  useStore.setState((st) => ({ chats: { ...st.chats, [ws]: list } }))
  return id
}

export function cancelChatDrag(): void {
  useStore.getState().setSplitDrag(null)
}

/** A window's handle: press and move to carry the window elsewhere in the split. */
export function onGripPointerDown(e: React.PointerEvent, tile: SplitTile): void {
  if (e.button !== 0) return
  e.preventDefault()
  const x0 = e.clientX
  const y0 = e.clientY
  let live = false
  const move = (ev: PointerEvent): void => {
    if (!live && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return
    live = true
    moveChatDrag(tile, ev.clientX, ev.clientY)
  }
  const up = (ev: PointerEvent): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('keydown', esc)
    if (live) finishChatDrag(ev.clientX, ev.clientY)
  }
  const esc = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('keydown', esc)
    cancelChatDrag()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('keydown', esc)
}

/** Put focus in the composer of the window that is now focused, once it has rendered. */
export function focusComposerSoon(): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() =>
      window.dispatchEvent(new CustomEvent('cove:command-focus-composer'))
    )
  )
}
