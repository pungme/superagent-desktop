import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AgentIcon } from './AgentIcon'
import { NudgeChip } from './NudgeChip'
import {
  agentTopic,
  groupOf,
  stateLabel,
  nudgeChip,
  ticketLabel,
  titleWithoutKey,
  trackerKey,
  type AgentFilter,
  type ConductorSession,
  type SessionGroupKey
} from '../../../shared/conductor'
import { summaryLine } from '../../../shared/agent-images'
import { useStore } from '../state'
import { PILL, fitFleet, fleetGroups, fleetOrder, type FleetGroup } from '../lib/agent-fleet'
import { slotPill } from '../../../shared/conductor-load'
import { ProgressEdge, ProgressText } from './AgentProgress'
import { progressWords } from '../../../shared/agent-progress'
import './agent-open.css'
import './agent-state.css'

/**
 * The look of an OPENED agent in the Conductor (SessionInspector): it is one of the agents the
 * Conductor runs, not a lone chat. Three parts: the wire (a stub of the list's spine that elbows
 * into the header, where the Conductor's pulse arrives), the header card, and the fleet strip
 * (the other agents as chips, a one-line summary, and a chip for others that need you).
 */

/** What the agent is doing right now, for a hover card and a screen reader. */
function stepOf(s: ConductorSession, doing: string | undefined): string {
  const g = groupOf(s)
  if (g === 'needs-you')
    return s.stateWhy ? `Needs you: ${s.stateWhy}` : 'Waiting for you to answer'
  const held = slotPill(s)
  if (held) return held
  if (g === 'working' && doing) return doing
  if (g === 'working') return 'Working'
  if (g === 'waiting' || (g === 'done' && s.stateWhy)) return stateLabel(s)
  return summaryLine(s.summary || s.preview || '', (s.images ?? []).length) || PILL[groupOf(s)]
}

/** The wire from the Conductor side, and the header card it elbows into. */
export function AgentHeaderCard({
  session,
  index,
  total,
  cueN,
  lit,
  head
}: {
  session: ConductorSession
  /** Zero-based place in the list, -1 for an agent that is closed. */
  index: number
  total: number
  cueN: number
  /** The Conductor's cue is still glowing on the card. */
  lit: boolean
  /** The row above the card (Back, the actions); the wire runs down beside it. */
  head: React.ReactNode
}): React.JSX.Element {
  const g = groupOf(session)
  const key = trackerKey(session.title)
  const name = titleWithoutKey(session.title) || 'Untitled'
  return (
    <>
      <div className="oa-gut oa-gut-a" aria-hidden="true">
        <i className="oa-root" title="Conductor" />
        <i className={`oa-line ${g}`} />
        {g === 'working' && <i className="oa-flow a" />}
      </div>
      {head}
      <div className="oa-gut oa-gut-b" aria-hidden="true" data-testid="agent-wire">
        <i className={`oa-elbow ${g}`} />
        {g === 'working' && <i className="oa-flow b" />}
        {cueN > 0 && (
          <span key={cueN} data-testid="agent-wire-pulse">
            <i className="oa-pulse a" />
            <i className="oa-pulse b" />
          </span>
        )}
      </div>
      <header
        className={`oa-card ${g}${lit ? ' cued' : ''}`}
        data-testid="agent-header"
        data-status={g}
      >
        {lit && <i key={cueN} className="oa-bloom" aria-hidden="true" />}
        <ProgressEdge progress={g === 'closed' ? undefined : session.progress} />
        <span className="oa-tile">
          <AgentIcon topic={agentTopic(session)} size={34} />
        </span>
        <div className="oa-body">
          <h3 className="oa-name" title={session.title} data-testid="agent-name">
            {name}
          </h3>
          <div className="oa-chips">
            <span
              className={`oa-pill ${g}${slotPill(session) ? ' slot-wait' : ''}`}
              data-testid="agent-status"
            >
              <i />
              {slotPill(session) ?? stateLabel(session)}
            </span>
            {key && <b className="cd-ticket oa-chip">{key}</b>}
            {session.ticket != null && (
              <span
                className="cd-num oa-chip"
                data-testid="agent-number"
                title="The number the Conductor uses for this agent"
              >
                {ticketLabel(session.ticket)}
              </span>
            )}
            {session.branch && (
              <code className="cd-branch oa-chip oa-branch" title={session.branch}>
                {session.branch}
              </code>
            )}
          </div>
          <p className="oa-quiet" data-testid="agent-position">
            {index >= 0 ? (
              <>
                {`Agent ${index + 1} of ${total} · `}
                {session.progress && (
                  <>
                    <ProgressText progress={session.progress} words />
                    {' · '}
                  </>
                )}
                reporting to Conductor
              </>
            ) : (
              'Closed · was reporting to Conductor'
            )}
          </p>
        </div>
      </header>
    </>
  )
}

/** The hover card of a chip: the title and what it is at right now. */
function Tip({
  at,
  title,
  step,
  status,
  nudge
}: {
  at: { x: number; y: number }
  title: string
  step: string
  status: SessionGroupKey
  nudge?: { label: string; title: string; last?: string } | null
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [x, setX] = useState(at.x)
  useLayoutEffect(() => {
    const w = ref.current?.offsetWidth ?? 220
    setX(Math.max(8, Math.min(at.x - w / 2, window.innerWidth - w - 8)))
  }, [at.x])
  return createPortal(
    <div
      ref={ref}
      className="of-tip"
      style={{ left: x, top: at.y }}
      role="tooltip"
      data-testid="fleet-tip"
    >
      <b>{title}</b>
      <span className={`of-tip-step ${status}`}>
        <i />
        {step}
      </span>
      {nudge && (
        <span className="of-tip-nudge">
          <NudgeChip chip={nudge} />
          <em>{nudge.last ? `stopped early · last ${nudge.last}` : 'stopped early'}</em>
        </span>
      )}
    </div>,
    document.body
  )
}

/** A tile, a "+N" and a count label cost this much of the strip (CSS: agent-open.css, .of-*). */
const TILE = 26
const TILE_GAP = 3
const MORE = 28
const LABEL_PAD = 12
const SEP = 17
/** The same two, tighter, when the labels are bare numbers (.terse). */
const LABEL_PAD_TERSE = 8
const SEP_TERSE = 13
/** Below this many tiles in view, the labels drop their words and keep the number. */
const WORDS_NEED = 5
/** The state dot before a bare number (.terse). */
const KEY_DOT = 10

/** Text width in the strip's label font, without touching the layout. */
let ctx: CanvasRenderingContext2D | null = null
function textWidth(text: string, font: string): number {
  ctx ??= document.createElement('canvas').getContext('2d')
  if (!ctx) return text.length * 6.5
  ctx.font = font
  return ctx.measureText(text).width
}

/**
 * The other agents, grouped as the list groups them: Needs you, Working, Waiting, Done. Each group
 * is a count label (it opens the list on that state) and the agents' topic tiles, one small state
 * dot inside each tile. What does not fit becomes a "+N" at the end of its group, never a
 * sideways scroll; the open agent always shows, ringed.
 */
export function AgentFleetStrip({
  sessions,
  openId,
  narrow,
  onSwitch,
  onShowGroup
}: {
  sessions: ConductorSession[]
  openId: string
  narrow: boolean
  onSwitch: (chatId: string) => void
  /** A group's label or its "+N": show the list on that state. */
  onShowGroup?: (filter: AgentFilter) => void
}): React.JSX.Element | null {
  const busy = useStore((s) => s.busy)
  const groups = fleetGroups(sessions)
  const order = groups.flatMap((g) => g.items)
  const navRef = useRef<HTMLElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [font, setFont] = useState('500 11.5px system-ui')
  const [tip, setTip] = useState<{
    id: string
    x: number
    y: number
  } | null>(null)
  const timer = useRef<number | null>(null)
  const show = (id: string, el: HTMLElement): void => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const r = el.getBoundingClientRect()
      // Below the header card, so it never covers the agent's title.
      const card = el.closest('.cd-insp')?.querySelector('.oa-card')?.getBoundingClientRect()
      setTip({ id, x: r.left + r.width / 2, y: Math.max(r.bottom, card?.bottom ?? 0) + 6 })
    }, 140)
  }
  const hide = (): void => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = null
    setTip(null)
  }
  useEffect(() => () => hide(), [])
  const any = order.length > 0
  useLayoutEffect(() => {
    const el = navRef.current
    if (!el) return
    const lab = el.querySelector('.of-lab')
    if (lab) setFont(getComputedStyle(lab).font)
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)))
    ro.observe(el)
    setWidth(Math.floor(el.getBoundingClientRect().width))
    return () => ro.disconnect()
  }, [any])

  if (order.length === 0) return null
  const tipOf = tip ? order.find((s) => s.chatId === tip.id) : undefined

  // Labels with their words when that still leaves room for a few tiles, else the numbers alone.
  const labelCost = (gs: FleetGroup[], words: boolean): number =>
    gs.reduce(
      (n, g) =>
        n +
        (words ? LABEL_PAD : LABEL_PAD_TERSE + KEY_DOT) +
        textWidth(words ? `${g.items.length} ${g.word}` : `${g.items.length}`, font) +
        TILE_GAP,
      0
    ) +
    (words ? SEP : SEP_TERSE) * (gs.length - 1)
  const tileCost = TILE + TILE_GAP
  const w = width || 9999
  const words = w - labelCost(groups, true) >= Math.min(order.length, WORDS_NEED) * tileCost
  // Not even the labels fit: the last states fold into one "+N" that opens the whole list.
  let labeled = groups
  let room = w - labelCost(labeled, words)
  for (;;) {
    if (room >= 0 || labeled.length < 2) break
    // The last state that does not hold the open agent goes first.
    const drop = labeled.findLastIndex((g) => !g.items.some((s) => s.chatId === openId))
    if (drop < 0) break
    labeled = labeled.filter((_, i) => i !== drop)
    room = w - labelCost(labeled, words) - (words ? SEP : SEP_TERSE) - MORE
  }
  const folded = order.length - labeled.reduce((n, g) => n + g.items.length, 0)
  const fits = fitFleet(labeled, openId, room, tileCost, MORE + TILE_GAP)

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const all = [...(rowRef.current?.querySelectorAll<HTMLElement>('button') ?? [])]
    const i = all.indexOf(document.activeElement as HTMLElement)
    const next = all[i + (e.key === 'ArrowRight' ? 1 : -1)]
    if (next) {
      e.preventDefault()
      next.focus()
    }
  }

  return (
    <>
      <nav
        className={`of${narrow ? ' narrow' : ''}${words ? '' : ' terse'}`}
        aria-label="Agents"
        data-testid="agent-fleet"
        ref={navRef}
      >
        <div
          className="of-groups"
          ref={rowRef}
          onKeyDown={onKey}
          data-testid="fleet-summary"
          aria-label={groups.map((g) => `${g.items.length} ${g.word}`).join(', ')}
        >
          {labeled.map((g, gi) => {
            const fit = fits[gi]
            const n = g.items.length
            return (
              <div
                key={g.key}
                className={`of-grp ${g.key}`}
                role="group"
                aria-label={`${n} ${g.word}`}
              >
                <button
                  className="of-lab"
                  data-testid="fleet-group"
                  data-group={g.key}
                  title={`${PILL[g.key]}: ${n}. Show them in the list`}
                  onClick={() => onShowGroup?.(g.filter)}
                >
                  <i className={`of-key ${g.key}`} aria-hidden="true" />
                  <b>{n}</b>
                  <span className="of-lab-w"> {g.word}</span>
                </button>
                {fit.shown.map((id) => {
                  const s = g.items.find((x) => x.chatId === id)!
                  const i = order.indexOf(s)
                  const here = id === openId
                  const step = stepOf(s, busy[id]?.doing)
                  const name = titleWithoutKey(s.title) || 'Untitled'
                  return (
                    <button
                      key={id}
                      className={`of-chip ${g.key}${here ? ' here' : ''}`}
                      data-testid="fleet-chip"
                      data-chat={id}
                      data-status={g.key}
                      aria-current={here ? 'true' : undefined}
                      aria-label={`Agent ${i + 1} of ${order.length}: ${name}, ${PILL[g.key].toLowerCase()}${s.progress ? `, ${progressWords(s.progress)}` : ''}. ${step}${nudgeChip(s) ? ' ' + nudgeChip(s)!.title : ''}`}
                      onClick={() => {
                        hide()
                        if (!here) onSwitch(id)
                      }}
                      onMouseEnter={(e) => show(id, e.currentTarget)}
                      onMouseLeave={hide}
                      onFocus={(e) => {
                        if (e.currentTarget.matches(':focus-visible')) show(id, e.currentTarget)
                      }}
                      onBlur={hide}
                    >
                      <AgentIcon topic={agentTopic(s)} size={TILE} glyph={14} named={false} />
                      <i className={`of-dot ${g.key}`} aria-hidden="true" />
                    </button>
                  )
                })}
                {fit.hidden > 0 && fit.shown.length > 0 && (
                  <button
                    className="of-more"
                    data-testid="fleet-more"
                    data-group={g.key}
                    title={`${fit.hidden} more: show them in the list`}
                    aria-label={`${fit.hidden} more ${g.word}: show them in the list`}
                    onClick={() => onShowGroup?.(g.filter)}
                  >
                    +{fit.hidden}
                  </button>
                )}
              </div>
            )
          })}
          {folded > 0 && (
            <div className="of-grp rest">
              <button
                className="of-more"
                data-testid="fleet-more"
                data-group="rest"
                title={`${folded} more: show every agent in the list`}
                aria-label={`${folded} more agents: show every agent in the list`}
                onClick={() => onShowGroup?.('active')}
              >
                +{folded}
              </button>
            </div>
          )}
        </div>
      </nav>
      {tip && tipOf && (
        <Tip
          at={tip}
          title={titleWithoutKey(tipOf.title) || 'Untitled'}
          step={`${tipOf.progress && groupOf(tipOf) !== 'closed' ? `${progressWords(tipOf.progress)} · ` : ''}${stepOf(tipOf, busy[tipOf.chatId]?.doing)}`}
          status={groupOf(tipOf)}
          nudge={nudgeChip(tipOf)}
        />
      )}
    </>
  )
}

/** Another agent needs you: a small amber chip that jumps there without leaving the pane. */
export function FleetAsk({
  sessions,
  openId,
  onSwitch
}: {
  sessions: ConductorSession[]
  openId: string
  onSwitch: (chatId: string) => void
}): React.JSX.Element | null {
  const asking = fleetOrder(sessions).filter(
    (s) => s.chatId !== openId && groupOf(s) === 'needs-you'
  )
  if (asking.length === 0) return null
  return (
    <button
      className="of-ask"
      data-testid="fleet-ask"
      data-chat={asking[0].chatId}
      onClick={() => onSwitch(asking[0].chatId)}
      title={`${titleWithoutKey(asking[0].title)} needs you. Go there.`}
    >
      <i aria-hidden="true" />
      <span className="of-ask-t">
        <b>Needs you</b> · {titleWithoutKey(asking[0].title) || 'Untitled'}
      </span>
      {asking.length > 1 && <span className="of-ask-n">+{asking.length - 1}</span>}
      <span aria-hidden="true">›</span>
    </button>
  )
}
