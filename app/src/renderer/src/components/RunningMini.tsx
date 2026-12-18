import { useEffect, useState } from 'react'
import {
  miniFit,
  runAge,
  runCountTitle,
  runTitle,
  type RunningItem
} from '../../../shared/running-mini'
import './running-mini.css'

/**
 * The opened chat's "Running in background" strip, in a mini form on an agent's card: its
 * sub-agents and background tasks by name (shared/running-mini.ts, from main's live list). Up to
 * three chips and "+N"; a chip's tooltip has the whole name. A click opens the agent with that
 * one's pill open. Lives inside the card's own button, so the chips are spans that act as buttons.
 *
 * The row folds in and out (its height animates) so the card never jumps, and is gone, with no
 * empty row, once nothing runs.
 */
export function RunningMini({
  items,
  onOpen
}: {
  items: RunningItem[]
  onOpen: (it: RunningItem) => void
}): React.JSX.Element | null {
  const { shown: list, on } = useLinger(items)
  const now = useNow(items)
  if (!list.length) return null
  const { shown, more } = miniFit(list)
  const act = (e: React.SyntheticEvent, it: RunningItem): void => {
    e.preventDefault()
    e.stopPropagation()
    onOpen(it)
  }
  const moreChip = (n: number, fit: 'wide' | 'narrow'): React.JSX.Element => (
    <span
      role="button"
      tabIndex={0}
      className={`rm-more ${fit}`}
      data-testid={`running-mini-more${fit === 'narrow' ? '-narrow' : ''}`}
      title={`${runCountTitle(list)}\nClick to open the agent`}
      onClick={(e) => act(e, list[list.length - n])}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') act(e, list[list.length - n])
      }}
    >
      +{n}
    </span>
  )
  return (
    <span className={`rm-fold${on ? ' on' : ''}`} data-testid="running-mini">
      <span className="rm-row">
        {shown.map((it) => {
          const age = it.kind === 'task' ? runAge(it.startedAt, now) : ''
          return (
            <span
              key={it.id}
              role="button"
              tabIndex={0}
              className={`rm-chip ${it.kind}`}
              data-testid="running-mini-chip"
              title={`${runTitle(it, now)}\nClick to open it`}
              onClick={(e) => act(e, it)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') act(e, it)
              }}
            >
              <i className={it.kind === 'agent' ? 'rm-spin' : 'rm-dot'} aria-hidden="true" />
              <span className="rm-name">{it.label}</span>
              {age && <span className="rm-age">{age}</span>}
            </span>
          )
        })}
        {more > 0 && moreChip(more, 'wide')}
        {/* A narrow card shows its first chip only (running-mini.css, a container query), so
            this count covers the rest. */}
        {shown.length > 1 && moreChip(more + shown.length - 1, 'narrow')}
      </span>
    </span>
  )
}

/** One-line rows: only a tiny green dot and how many run; the tooltip names them. */
export function RunningCount({ items }: { items: RunningItem[] }): React.JSX.Element | null {
  if (!items.length) return null
  return (
    <span className="rm-count" data-testid="running-mini-count" title={runCountTitle(items)}>
      <i aria-hidden="true" />
      {items.length}
    </span>
  )
}

/** Fold time in agent-cards.css: the row stays drawn while it closes, then goes. */
const FOLD_MS = 220

/**
 * The items to draw and whether the row is open. A row that empties keeps its last chips while it
 * folds shut, and a new one opens from zero height, so nothing below the card jumps.
 */
function useLinger(items: RunningItem[]): { shown: RunningItem[]; on: boolean } {
  const has = items.length > 0
  const [kept, setKept] = useState(items)
  // The last list that had something in it, kept while the row folds shut.
  if (has && kept !== items) setKept(items)
  const [on, setOn] = useState(has)
  const [gone, setGone] = useState(!has)
  useEffect(() => {
    if (has) {
      // Drawn closed first, opened on the next frame, so the height animates.
      const f = requestAnimationFrame(() => {
        setGone(false)
        setOn(true)
      })
      return () => cancelAnimationFrame(f)
    }
    const f = requestAnimationFrame(() => setOn(false))
    const t = setTimeout(() => setGone(true), FOLD_MS)
    return () => {
      cancelAnimationFrame(f)
      clearTimeout(t)
    }
  }, [has])
  return { shown: has || !gone ? (has ? items : kept) : [], on }
}

/**
 * The clock the ages read: taken after each change of the list (the card re-renders on every
 * change main pushes), never by a timer of its own.
 */
function useNow(items: RunningItem[]): number {
  const [now, setNow] = useState(0)
  useEffect(() => {
    // Only a new clock when an age it shows would read differently: shown again (a hidden list's
    // effects re-run) or re-rendered, the card is not drawn again for nothing.
    const f = requestAnimationFrame(() => {
      const t = Date.now()
      setNow((p) =>
        p && items.every((it) => runAge(it.startedAt, p) === runAge(it.startedAt, t)) ? p : t
      )
    })
    return () => cancelAnimationFrame(f)
  }, [items])
  return now
}
