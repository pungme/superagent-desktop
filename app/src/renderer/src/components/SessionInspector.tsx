import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { groupOf, type AgentFilter, type ConductorSession } from '../../../shared/conductor'
import { useStore } from '../state'
import { AgentFleetStrip, AgentHeaderCard } from './AgentFleet'
import { fleetOrder, ownsDock, sameRect, useCue } from '../lib/agent-fleet'
import type { ConductorLoad } from '../../../shared/conductor-load'

/** The box an absolutely placed desk is measured against: the nearest positioned ancestor. */
function containingBlock(el: HTMLElement | null): HTMLElement | null {
  let n = el
  while (n && getComputedStyle(n).position === 'static') n = n.parentElement
  return n
}

/**
 * Keeps the agent's own desk (its real, mounted EasyChat: every feature of a normal chat) placed
 * over `slot`. The desk is not rendered here: WorkspaceView's keyed list places it, so it is never
 * mounted twice and its agent never restarts (see the store's `dock`).
 */
function useDock(
  workspaceId: string,
  chatId: string,
  slot: React.RefObject<HTMLDivElement | null>,
  on: boolean
): void {
  const setDock = useStore((s) => s.setDock)
  useLayoutEffect(() => {
    if (!on) return
    let raf = 0
    let misses = 0
    // Only this inspector's own dock is ever cleared. A Conductor desk kept mounted in the
    // background (another project, a recent chat) keeps its inspector and this check: when it
    // cleared whatever dock there was, the agent open on screen blanked every 500 ms, and more so
    // the longer the app ran and the more projects' agents had been opened (beta.83, 2026-11-30).
    const empty = (): void => {
      if (++misses >= 2 && ownsDock(useStore.getState().dock, workspaceId, chatId)) setDock(null)
    }
    // While following a move (the view's slide), the docked desk is moved by its style directly
    // and the store hears only the end: a store update per frame rendered the desk ~30 times
    // while the agent's chat was mounting.
    const measure = (live = false): void => {
      const el = slot.current
      const desk = el?.closest<HTMLElement>('.workspace-view') ?? null
      const cb = containingBlock(desk?.parentElement ?? null)
      // One empty read (a slot between two layouts) never un-docks the chat: the desk would blank
      // for a frame. It takes two in a row, and the resize observer re-measures at once.
      if (!el || !cb || el.getClientRects().length === 0) return empty()
      const r = el.getBoundingClientRect()
      const c = cb.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) return empty()
      misses = 0
      const rect = {
        x: r.left - c.left - cb.clientLeft + cb.scrollLeft,
        y: r.top - c.top - cb.clientTop + cb.scrollTop,
        w: r.width,
        h: r.height
      }
      const cur = useStore.getState().dock
      const mine = cur?.chatId === chatId && cur.ws === workspaceId ? cur : null
      const docked = mine
        ? cb.querySelector<HTMLElement>(
            // Not while its page shows big: the modal keeps its own place (dock-big.css).
            `.workspace-view.docked:not(.dock-big)[data-desk="${CSS.escape(chatId)}"]`
          )
        : null
      const place = (to: typeof rect): void => {
        if (!docked) return
        docked.style.left = `${to.x}px`
        docked.style.top = `${to.y}px`
        docked.style.width = `${to.w}px`
        docked.style.height = `${to.h}px`
      }
      if (live && docked) return place(rect)
      // A move under half a pixel is not a move: no store update, no render of the desk.
      if (!live && mine && sameRect(mine.rect, rect)) {
        // But the desk may not be where the store says: when the frames stop in the middle of a slide
        // (the window behind another app), the last place written by hand is the slide's first one,
        // and the chat stood 28 px beside its card for good (2026-12-25).
        const at = docked && {
          x: parseFloat(docked.style.left),
          y: parseFloat(docked.style.top),
          w: parseFloat(docked.style.width),
          h: parseFloat(docked.style.height)
        }
        if (at && !sameRect(at, mine.rect)) place(mine.rect)
        return
      }
      setDock({ ws: workspaceId, chatId, rect })
    }
    // Follow the slot through the view's slide, resizes and the panels moving around it.
    const follow = (ms: number): void => {
      const until = performance.now() + ms
      const tick = (): void => {
        const more = performance.now() < until
        measure(more)
        if (more) raf = requestAnimationFrame(tick)
      }
      cancelAnimationFrame(raf)
      tick()
    }
    follow(400)
    const ro = new ResizeObserver(() => follow(120))
    if (slot.current) ro.observe(slot.current)
    const root = slot.current?.closest('.workspace-view')
    if (root) ro.observe(root)
    const onMove = (): void => follow(120)
    // A move that changes no size (a bar appearing above, a scrollbar) is caught by a light check.
    const t = window.setInterval(() => {
      if (!document.hidden) measure()
    }, 500)
    window.addEventListener('resize', onMove)
    window.addEventListener('cove:layout-moved', onMove)
    return () => {
      cancelAnimationFrame(raf)
      window.clearInterval(t)
      ro.disconnect()
      window.removeEventListener('resize', onMove)
      window.removeEventListener('cove:layout-moved', onMove)
      const d = useStore.getState().dock
      if (ownsDock(d, workspaceId, chatId)) setDock(null)
    }
  }, [workspaceId, chatId, on, slot, setDock])
}

/**
 * One agent, opened inside the Conductor view: the header card, the wire and the fleet strip on
 * top; below, the agent's own chat (the same EasyChat a normal chat is, docked over the slot), so
 * everything a chat can do works here too.
 */
export function SessionInspector({
  workspaceId,
  session,
  sessions,
  load,
  mini = false,
  ghost = false,
  onSwitch,
  onBack,
  onShowGroup,
  onOpenChat
}: {
  workspaceId: string
  session: ConductorSession
  /** Every agent of the Conductor, for the fleet strip. */
  sessions: ConductorSession[]
  /** The Mac is busy or agents wait for a build slot: a chip in the header. */
  load?: ConductorLoad
  /** The window is narrow (To-dos or Files are open): the strip is dots. */
  mini?: boolean
  /** The copy that slides out: it draws the frame only and never takes the chat. */
  ghost?: boolean
  /** Another agent was picked from the strip, or the keys. */
  onSwitch: (chatId: string) => void
  onBack: () => void
  /** A state's label or "+N" in the strip: the list, filtered to that state. */
  onShowGroup?: (filter: AgentFilter) => void
  onOpenChat: () => void
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const slotRef = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(mini)
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setNarrow(mini || e.contentRect.width < 340))
    ro.observe(el)
    return () => ro.disconnect()
  }, [mini])
  const cue = useCue(workspaceId, session.chatId)
  const order = fleetOrder(sessions)
  const index = order.findIndex((x) => x.chatId === session.chatId)
  useDock(workspaceId, session.chatId, slotRef, !ghost)

  return (
    <div
      className={`cd-insp oa-st-${groupOf(session)}${narrow ? ' oa-narrow' : ''}`}
      data-testid="conductor-inspector"
      data-chat={session.chatId}
      ref={rootRef}
    >
      <div className="oa-top">
        <AgentHeaderCard
          session={session}
          index={index}
          total={order.length}
          cueN={cue.n}
          lit={cue.lit}
          load={load}
          head={
            <div className="cd-insp-head">
              {/* Line one: the way back on the left, Open as full chat on the right. */}
              <div className="oa-head-row" data-testid="agent-summary-row">
                <button
                  className="cd-insp-back"
                  onClick={onBack}
                  title="Back to all agents (Esc or ⌘[)"
                  aria-label="Back to all agents"
                  aria-keyshortcuts="Escape Meta+["
                  data-testid="conductor-inspector-back"
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="12"
                    height="12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M10 3 5 8l5 5" />
                  </svg>
                  All agents
                </button>
                <button
                  className={`oa-keep${session.keepUntilDone ? ' on' : ''}`}
                  onClick={() =>
                    void window.cove.conductorSetKeepUntilDone(workspaceId, session.chatId, !session.keepUntilDone)
                  }
                  data-keytip={session.keepUntilDone ? 'Keeping it going until done' : 'Keep going until done'}
                  data-keytip-keys="⌥⌘K"
                  data-keytip-hint={
                    session.keepUntilDone
                      ? 'It is sent on whenever it stops without DONE. Press to switch off'
                      : 'Send it on whenever it stops without DONE. It never answers a question for you'
                  }
                  aria-label="Keep going until done"
                  aria-keyshortcuts="Alt+Meta+K"
                  aria-pressed={!!session.keepUntilDone}
                  data-testid="conductor-inspector-keep"
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M2.5 8h9M8.5 4l4 4-4 4" />
                    <path d="M13.5 3v10" />
                  </svg>
                  <span className="oa-keep-word">
                    {session.keepUntilDone
                      ? session.keepRunCount
                        ? `Keeping going · ${session.keepRunCount}`
                        : 'Keeping going'
                      : 'Keep going'}
                  </span>
                </button>
                <button
                  className="oa-full"
                  onClick={onOpenChat}
                  data-keytip="Open big"
                  data-keytip-hint="Over the Conductor, with its page when it has one. Esc comes back"
                  aria-label="Open big"
                  data-testid="conductor-inspector-full"
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />
                  </svg>
                </button>
              </div>
              {/* Line two: the agents themselves, a row of its own that scrolls sideways. */}
              <AgentFleetStrip
                sessions={sessions}
                openId={session.chatId}
                narrow={narrow}
                onSwitch={onSwitch}
                onShowGroup={onShowGroup}
              />
            </div>
          }
        />
      </div>
      <div className="oa-chat-slot" ref={slotRef} data-testid="agent-chat-slot" />
    </div>
  )
}
