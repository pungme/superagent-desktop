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
  type ConductorSession,
  type SessionGroupKey
} from '../../../shared/conductor'
import { summaryLine } from '../../../shared/agent-images'
import { useStore } from '../state'
import { PILL, fleetCounts, fleetOrder } from '../lib/agent-fleet'
import { slotPill } from '../../../shared/conductor-load'
import { ProgressEdge, ProgressRing, ProgressText } from './AgentProgress'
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
  if (g === 'needs-you') return s.stateWhy ? `Needs you: ${s.stateWhy}` : 'Waiting for you to answer'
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

/** The other agents as small chips, a summary of the fleet, and a way to jump to one that needs you. */
export function AgentFleetStrip({
  sessions,
  openId,
  narrow,
  onSwitch
}: {
  sessions: ConductorSession[]
  openId: string
  narrow: boolean
  onSwitch: (chatId: string) => void
}): React.JSX.Element | null {
  const busy = useStore((s) => s.busy)
  const order = fleetOrder(sessions)
  const scroller = useRef<HTMLDivElement>(null)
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
  // The open agent stays in view when the arrows move along the strip.
  useLayoutEffect(() => {
    const el = scroller.current?.querySelector<HTMLElement>('[aria-current="true"]')
    el?.scrollIntoView({
      inline: 'center',
      block: 'nearest',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
    })
  }, [openId, order.length, narrow])

  if (order.length === 0) return null
  const counts = fleetCounts(sessions)
  const tipOf = tip ? order.find((s) => s.chatId === tip.id) : undefined

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const all = [...(scroller.current?.querySelectorAll<HTMLElement>('button') ?? [])]
    const i = all.indexOf(document.activeElement as HTMLElement)
    const next = all[i + (e.key === 'ArrowRight' ? 1 : -1)]
    if (next) {
      e.preventDefault()
      next.focus()
    }
  }

  return (
    <>
      <nav className={`of${narrow ? ' narrow' : ''}`} aria-label="Agents" data-testid="agent-fleet">
        <div className="of-scroll" ref={scroller} onKeyDown={onKey}>
          {order.map((s, i) => {
            const g = groupOf(s)
            const here = s.chatId === openId
            const step = stepOf(s, busy[s.chatId]?.doing)
            const name = titleWithoutKey(s.title) || 'Untitled'
            return (
              <button
                key={s.chatId}
                className={`of-chip ${g}${here ? ' here' : ''}`}
                data-testid="fleet-chip"
                data-chat={s.chatId}
                data-status={g}
                aria-current={here ? 'true' : undefined}
                aria-label={`Agent ${i + 1} of ${order.length}: ${name}, ${PILL[g].toLowerCase()}${s.progress ? `, ${progressWords(s.progress)}` : ''}. ${step}${nudgeChip(s) ? ' ' + nudgeChip(s)!.title : ''}`}
                onClick={() => {
                  hide()
                  if (!here) onSwitch(s.chatId)
                }}
                onMouseEnter={(e) => show(s.chatId, e.currentTarget)}
                onMouseLeave={hide}
                onFocus={(e) => {
                  if (e.currentTarget.matches(':focus-visible')) show(s.chatId, e.currentTarget)
                }}
                onBlur={hide}
              >
                {g === 'working' && <i className="of-orbit" aria-hidden="true" />}
                <ProgressRing progress={g === 'closed' ? undefined : s.progress} />
                {!narrow && <AgentIcon topic={agentTopic(s)} size={22} />}
                <i className={`of-dot ${g}`} aria-hidden="true" />
                {g === 'needs-you' && !narrow && (
                  <i className="of-badge" aria-hidden="true">
                    !
                  </i>
                )}
              </button>
            )
          })}
        </div>
        <span
          className="of-sum"
          data-testid="fleet-summary"
          aria-label={counts.map((c) => `${c.n} ${c.word}`).join(', ')}
        >
          {counts.map((c) => (
            <span key={c.key} className={`of-sum-i ${c.key}`}>
              <i aria-hidden="true" />
              {c.n}
              <em> {c.word}</em>
            </span>
          ))}
        </span>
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
  const asking = fleetOrder(sessions).filter((s) => s.chatId !== openId && groupOf(s) === 'needs-you')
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
