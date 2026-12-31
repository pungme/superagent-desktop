import { cmdKey, ctrlKey } from '../lib/platform'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AgentIcon } from './AgentIcon'
import { AgentRef, refColumn } from './AgentRef'
import { NudgeChip } from './NudgeChip'
import {
  agentTopic,
  groupOf,
  isReviewed,
  sentBackLine,
  stateLabel,
  stateTone,
  nudgeChip,
  agentRef,
  titleWithoutKey,
  type AgentFilter,
  type ConductorSession
} from '../../../shared/conductor'
import { summaryLine } from '../../../shared/agent-images'
import { useStore } from '../state'
import { PILL, chipsPast, fleetGroups, scrollToShow } from '../lib/agent-fleet'
import { slotPill } from '../../../shared/conductor-load'
import { ProgressEdge, ProgressText } from './AgentProgress'
import { useOaWire } from '../lib/oa-wire'
import { progressWords } from '../../../shared/agent-progress'
import { MacBusyLine } from './MacBusy'
import type { ConductorLoad } from '../../../shared/conductor-load'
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
  if (g === 'working') return stateLabel(s)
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
  head,
  load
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
  /** The Mac is busy or agents wait for a build slot: a chip at the end of the position line. */
  load?: ConductorLoad
}): React.JSX.Element {
  const g = groupOf(session)
  const name = titleWithoutKey(session.title) || 'Untitled'
  const wireRef = useRef<SVGSVGElement>(null)
  useOaWire(wireRef, session.chatId)
  return (
    <>
      <svg
        ref={wireRef}
        className={`oa-wire ${g}`}
        aria-hidden="true"
        data-testid="agent-wire-path"
      >
        <path fill="none" strokeLinecap="butt" strokeLinejoin="round" />
      </svg>
      <div className="oa-gut oa-gut-a" aria-hidden="true">
        <i className="oa-root" title="Conductor" />
        {g === 'working' && <i className="oa-flow a" />}
      </div>
      {head}
      <div className="oa-gut oa-gut-b" aria-hidden="true" data-testid="agent-wire">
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
        <ProgressEdge progress={g === 'closed' || isReviewed(session) ? undefined : session.progress} />
        <span className="oa-tile">
          <AgentIcon topic={agentTopic(session)} size={34} />
        </span>
        <div className="oa-body">
          <h3 className="oa-name" title={session.title} data-testid="agent-name">
            {name}
          </h3>
          <div className="oa-chips">
            <span
              className={`oa-pill ${stateTone(session)}${slotPill(session) ? ' slot-wait' : ''}`}
              data-testid="agent-status"
            >
              <i />
              {slotPill(session) ?? stateLabel(session)}
            </span>
            <AgentRef s={session} className="oa-ref" />
            {session.status !== 'closed' && sentBackLine(session) && (
              <span className="oa-sent-back" data-testid="agent-sent-back">
                {sentBackLine(session)}
              </span>
            )}
            {session.branch && (
              <code className="cd-branch oa-chip oa-branch" title={session.branch}>
                {session.branch}
              </code>
            )}
          </div>
          <div className="oa-quiet">
            <span className="oa-quiet-t" data-testid="agent-position">
              {index >= 0 ? (
                <>
                  {`Agent ${index + 1} of ${total} · `}
                  {session.progress && !isReviewed(session) && (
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
            </span>
            <MacBusyLine load={load} chip />
          </div>
          {session.status !== 'closed' && <OpenTodos chatId={session.chatId} items={session.progress?.items} />}
        </div>
      </header>
    </>
  )
}

/** The opened agent's to-do progress (agent_todos): one quiet line, "▬ 3 of 7 done · now …". The list
 *  is shown once: the chat's Tasks panel below has it whenever the chat holds the list (it was doubled
 *  here); only when the panel is empty (the list came before the chat was opened) does a click here
 *  unfold it. */
function OpenTodos({
  chatId,
  items
}: {
  chatId: string
  items?: { text: string; status: string }[]
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const panelHasIt = useStore((st) => (st.todos[chatId]?.length ?? 0) > 0)
  if (!items?.length) return null
  const done = items.filter((t) => t.status === 'completed').length
  const now = items.find((t) => t.status === 'in_progress')
  const line = (
    <>
      <span className={`cr-todo-meter${done === items.length ? ' all' : ''}`}>
        <span className="cr-bar">
          <i style={{ width: `${(done / items.length) * 100}%` }} />
        </span>
        <span className="oa-todos-n">
          {done} of {items.length} done
        </span>
      </span>
      {now && !(open && !panelHasIt) && <span className="oa-todos-now">· now: {now.text}</span>}
    </>
  )
  if (panelHasIt)
    return (
      <div className="oa-todos" data-testid="open-todos" title={`${done} of ${items.length} to-dos done`}>
        {line}
      </div>
    )
  return (
    <div className="oa-todos" data-testid="open-todos">
      <button type="button" className="oa-todos-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {line}
        <span className="oa-todos-chev" aria-hidden>
          {open ? '▴' : '▾'}
        </span>
      </button>
      {open && (
        <ul className="cr-todos" data-testid="open-todos-list">
          {items.map((t, i) => (
            <li key={i} className={`cr-todo cr-todo-${t.status}`}>
              <span className="cr-todo-dot" aria-hidden />
              {t.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** A chip's hover line: always its state in words first ("Working · Running tests"), then its
 *  progress and step, never the step alone. */
function tipStep(s: ConductorSession, doing: string | undefined): string {
  const g = groupOf(s)
  const state = PILL[g]
  const step = stepOf(s, doing)
  // "Reviewed · problems found" is a finished review's whole state: never "Done · Reviewed · …".
  const said = /^reviewed\b/i.test(step) || step.toLowerCase().startsWith(state.toLowerCase())
  const progress = s.progress && g !== 'closed' && !isReviewed(s) ? progressWords(s.progress) : ''
  // "Working · ~78% done", "Waiting · not finished · ~40% done", "Done · Shipped the fix".
  return [said ? step : state, progress, said ? '' : step].filter(Boolean).join(' · ')
}

/** The hover card of a chip: the title and what it is at right now. */
function Tip({
  at,
  title,
  step,
  status,
  here,
  nudge,
  num
}: {
  at: { x: number; y: number }
  title: string
  step: string
  /** Its colour class (`stateTone`). */
  status: string
  /** The agent open below. */
  here?: boolean
  nudge?: { label: string; title: string; last?: string } | null
  /** The Conductor's number for it ("#205"), after the title. */
  num?: string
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
      <b>
        {title}
        {num && <span className="of-tip-num"> {num}</span>}
      </b>
      {here && <em className="of-tip-here">Open now</em>}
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

/** One pill width for the strip's chips, from its longest id but never wider than "WD-123": a
 *  rare long key widens only its own chip. */
function stripColumn(sessions: ConductorSession[]): React.CSSProperties {
  const ch = Number(refColumn(sessions)['--ar-ch' as keyof React.CSSProperties] ?? 3)
  return { ['--ar-ch' as string]: String(Math.min(ch, 6)) }
}

/**
 * The agents, grouped as the list groups them (Needs you, Working, Waiting, Done), on a line of
 * their own under ‹ All agents. Each group is a small quiet label (it opens the list on that state)
 * and its agents as chips of one size: topic icon + ticket key / #N pill, so agents tell apart
 * without hovering. The row scrolls sideways (wheel, trackpad, keys) and never wraps; a "+N" at
 * its end shows only while chips are really out of sight (it scrolls on). The open agent is the
 * one softly filled, ringed chip and is kept in view.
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
  /** A group's label: show the list on that state. */
  onShowGroup?: (filter: AgentFilter) => void
}): React.JSX.Element | null {
  const busy = useStore((s) => s.busy)
  const groups = fleetGroups(sessions)
  const order = groups.flatMap((g) => g.items)
  const rowRef = useRef<HTMLDivElement>(null)
  const [edge, setEdge] = useState<{ left: boolean; past: number }>({ left: false, past: 0 })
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

  /** Which ends of the row have something out of sight (the fades and the "+N"). */
  const measure = (): void => {
    const el = rowRef.current
    if (!el) return
    const box = el.getBoundingClientRect()
    const rights = [...el.querySelectorAll<HTMLElement>('.of-chip')].map(
      (c) => c.getBoundingClientRect().right
    )
    const next = { left: el.scrollLeft > 1, past: chipsPast(rights, box.right) }
    setEdge((p) => (p.left === next.left && p.past === next.past ? p : next))
  }
  /** Scroll the row just enough to show `chip` whole. */
  const reveal = (chip: HTMLElement | null | undefined, smooth = false): void => {
    const el = rowRef.current
    if (!el || !chip) return
    const left = scrollToShow(
      { left: el.scrollLeft, width: el.clientWidth, max: el.scrollWidth - el.clientWidth },
      { left: chip.offsetLeft, width: chip.offsetWidth },
      // Clear of the fades and the "+N" that may appear at the right end.
      44
    )
    if (Math.abs(left - el.scrollLeft) >= 1)
      el.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' })
  }
  const any = order.length > 0
  useLayoutEffect(() => {
    const el = rowRef.current
    if (!el) return
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    const track = el.firstElementChild
    if (track) ro.observe(track)
    measure()
    return () => ro.disconnect()
  }, [any])
  // The open agent is always in view: on opening, on switching, and when the row changes.
  useLayoutEffect(() => {
    const el = rowRef.current
    reveal(el?.querySelector<HTMLElement>(`.of-chip[data-chat="${CSS.escape(openId)}"]`))
    measure()
  }, [openId, order.length])

  if (!any) return null
  const tipOf = tip ? order.find((s) => s.chatId === tip.id) : undefined

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    if (e.altKey || cmdKey(e) || ctrlKey(e) || e.shiftKey) return
    const all = [...(rowRef.current?.querySelectorAll<HTMLElement>('button') ?? [])]
    const i = all.indexOf(document.activeElement as HTMLElement)
    const next = all[i + (e.key === 'ArrowRight' ? 1 : -1)]
    if (next) {
      e.preventDefault()
      next.focus({ preventScroll: true })
      reveal(next, true)
    }
  }
  // A mouse wheel scrolls the row sideways (a trackpad already does).
  const onWheel = (e: React.WheelEvent): void => {
    const el = rowRef.current
    if (!el || el.scrollWidth <= el.clientWidth) return
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY
  }
  const more = (): void => {
    const el = rowRef.current
    if (el) el.scrollBy({ left: Math.max(80, el.clientWidth - 80), behavior: 'smooth' })
  }

  return (
    <>
      <nav
        className={`of${narrow ? ' narrow' : ''}`}
        aria-label="Conductor agents"
        data-testid="agent-fleet"
        style={stripColumn(order)}
      >
        <div
          className={`of-scroll${edge.left ? ' fade-l' : ''}${edge.past ? ' fade-r' : ''}`}
          ref={rowRef}
          onScroll={measure}
          onWheel={onWheel}
          onKeyDown={onKey}
          data-testid="fleet-summary"
          aria-label={groups.map((g) => `${g.items.length} ${g.word}`).join(', ')}
        >
          <div className="of-track">
            {groups.map((g) => {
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
                    onFocus={(e) => reveal(e.currentTarget)}
                  >
                    {PILL[g.key]}
                    <b>{n}</b>
                  </button>
                  {g.items.map((s) => {
                    const id = s.chatId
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
                        aria-label={`Agent ${i + 1} of ${order.length}: ${agentRef(s) ? agentRef(s) + ' ' : ''}${name}, ${PILL[g.key].toLowerCase()}${s.progress ? `, ${progressWords(s.progress)}` : ''}. ${step}${nudgeChip(s) ? ' ' + nudgeChip(s)!.title : ''}`}
                        onClick={() => {
                          hide()
                          if (!here) onSwitch(id)
                        }}
                        onMouseEnter={(e) => show(id, e.currentTarget)}
                        onMouseLeave={hide}
                        onFocus={(e) => {
                          reveal(e.currentTarget, true)
                          if (e.currentTarget.matches(':focus-visible')) show(id, e.currentTarget)
                        }}
                        onBlur={hide}
                      >
                        <span className="of-ic">
                          <AgentIcon topic={agentTopic(s)} size={18} glyph={11} named={false} />
                          {(g.key === 'needs-you' || g.key === 'working') && (
                            <i className={`of-dot ${g.key}`} aria-hidden="true" />
                          )}
                        </span>
                        <AgentRef s={s} className="of-ref" />
                      </button>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>
        {edge.past > 0 && (
          <button
            className="of-more"
            data-testid="fleet-more"
            title={`${edge.past} more agent${edge.past === 1 ? '' : 's'}: scroll to them`}
            aria-label={`${edge.past} more agents: scroll to them`}
            onClick={more}
          >
            +{edge.past}
          </button>
        )}
      </nav>
      {tip && tipOf && (
        <Tip
          at={tip}
          title={titleWithoutKey(tipOf.title) || 'Untitled'}
          num={agentRef(tipOf) || undefined}
          step={tipStep(tipOf, busy[tipOf.chatId]?.doing)}
          here={tipOf.chatId === openId}
          status={stateTone(tipOf)}
          nudge={nudgeChip(tipOf)}
        />
      )}
    </>
  )
}
