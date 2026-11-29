import { useLayoutEffect, useRef, useState } from 'react'
import {
  AGENT_FILTERS,
  FILTER_LABEL,
  isAgentFilter,
  type AgentFilter
} from '../../../shared/conductor'

import './agent-filters.css'

/** A count that ticks in when it changes; hidden at 0 (the segment stays). */
function Count({ n }: { n: number }): React.JSX.Element | null {
  if (!n) return null
  return (
    <span className="af-n" key={n}>
      {n}
    </span>
  )
}

/**
 * All · Working · Waiting · Needs you · Done · Closed, each with its count. A segmented control
 * while it fits beside the header's title; a compact dropdown when it does not, and always in the
 * compact column (`compact`). ←/→ (and Home/End) move between segments when it has focus.
 */
export function AgentFilters({
  value,
  onChange,
  counts,
  waitingWhy,
  compact
}: {
  value: AgentFilter
  onChange: (f: AgentFilter) => void
  counts: Record<AgentFilter, number>
  waitingWhy?: string
  compact?: boolean
}): React.JSX.Element {
  const boxRef = useRef<HTMLSpanElement>(null)
  const ghostRef = useRef<HTMLSpanElement>(null)
  const segRef = useRef<HTMLSpanElement>(null)
  // Where the segments go: beside AGENTS n, on a row of their own under it, or (no room even
  // there) a compact dropdown.
  const [place, setPlace] = useState<'beside' | 'below' | 'menu'>('beside')

  // Measure the segments' natural width (an invisible copy) against the header's room.
  useLayoutEffect(() => {
    if (compact) return
    const box = boxRef.current
    const ghost = ghostRef.current
    const head = box?.parentElement
    if (!box || !ghost || !head) return
    const check = (): void => {
      const cs = getComputedStyle(head)
      const inner = head.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
      const gap = parseFloat(cs.columnGap) || 0
      let others = 0
      for (const el of head.children)
        if (el !== box) others += (el as HTMLElement).offsetWidth + gap
      const need = ghost.offsetWidth
      setPlace(need <= inner - others + 0.5 ? 'beside' : need <= inner + 0.5 ? 'below' : 'menu')
    }
    check()
    const ro = new ResizeObserver(check)
    ro.observe(head)
    ro.observe(ghost)
    for (const el of head.children) ro.observe(el)
    return () => ro.disconnect()
  }, [compact])

  const title = (f: AgentFilter): string | undefined =>
    f === 'active'
      ? 'Every agent that is not closed'
      : f === 'waiting' && waitingWhy
        ? `Waiting: ${waitingWhy}`
        : undefined

  const onKey = (e: React.KeyboardEvent): void => {
    const i = AGENT_FILTERS.indexOf(value)
    const to =
      e.key === 'ArrowRight'
        ? Math.min(AGENT_FILTERS.length - 1, i + 1)
        : e.key === 'ArrowLeft'
          ? Math.max(0, i - 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? AGENT_FILTERS.length - 1
              : -1
    if (to < 0) return
    e.preventDefault()
    e.stopPropagation()
    const f = AGENT_FILTERS[to]
    onChange(f)
    segRef.current?.querySelector<HTMLButtonElement>(`[data-f="${f}"]`)?.focus()
  }

  const segments = (live: boolean): React.JSX.Element[] =>
    AGENT_FILTERS.map((f) => (
      <button
        key={f}
        type="button"
        data-f={live ? f : undefined}
        className={value === f ? 'on' : ''}
        role={live ? 'radio' : undefined}
        aria-checked={live ? value === f : undefined}
        tabIndex={live ? (value === f ? 0 : -1) : -1}
        title={live ? title(f) : undefined}
        onClick={live ? () => onChange(f) : undefined}
        data-testid={live ? `conductor-filter-${f}` : undefined}
      >
        {FILTER_LABEL[f]}
        {live ? (
          <Count n={counts[f]} />
        ) : counts[f] ? (
          <span className="af-n">{counts[f]}</span>
        ) : null}
      </button>
    ))

  const dropdown = compact || place === 'menu'
  return (
    <span
      ref={boxRef}
      className={`af${compact ? ' compact' : ''}${!compact && place === 'below' ? ' below' : ''}`}
      data-testid="conductor-filters"
      data-mode={dropdown ? 'menu' : 'segments'}
      data-place={compact ? 'menu' : place}
    >
      {!compact && (
        <span ref={ghostRef} className="cd-seg af-seg af-ghost" aria-hidden="true">
          {segments(false)}
        </span>
      )}
      {dropdown ? (
        <span className={`af-menu${value !== 'active' ? ' set' : ''}`}>
          <select
            aria-label="Show agents"
            value={value}
            onChange={(e) => isAgentFilter(e.target.value) && onChange(e.target.value)}
            data-testid="conductor-filter-menu"
          >
            {AGENT_FILTERS.map((f) => (
              <option key={f} value={f}>
                {FILTER_LABEL[f]}
                {counts[f] ? ` (${counts[f]})` : ''}
              </option>
            ))}
          </select>
          <span className="af-menu-face" aria-hidden="true">
            {FILTER_LABEL[value]}
            <Count n={counts[value]} />
            <svg width="8" height="5" viewBox="0 0 8 5">
              <path d="M1 1l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          </span>
        </span>
      ) : (
        <span
          ref={segRef}
          className="cd-seg af-seg cd-filters-row"
          role="radiogroup"
          aria-label="Show agents"
          onKeyDown={onKey}
        >
          {segments(true)}
        </span>
      )}
    </span>
  )
}
