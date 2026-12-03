import { useEffect, useLayoutEffect, useReducer, useRef } from 'react'
import type { ConductorSession } from '../../../shared/conductor'
import { groupOf } from '../../../shared/conductor'
import {
  emptyLinger,
  nextLingerEnd,
  stepLinger,
  type LingerState
} from '../../../shared/section-linger'

const reduced = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Which cards linger in their old section (shared/section-linger.ts) and which just arrived.
 * The change is found while rendering, so the first paint already holds the card in its old
 * place (an effect would paint it in the new one first, then glide it back). `reset` (another
 * project) starts over. Refs take the new state in a layout effect, so a discarded render
 * changes nothing; a timer re-renders when the next linger or arrival ends.
 */
export function useSectionLinger(
  sessions: readonly ConductorSession[] | null,
  reset: unknown
): LingerState {
  const committed = useRef<{ st: LingerState; reset: unknown; primed: boolean }>({
    st: emptyLinger(),
    reset,
    primed: false
  })
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const c = committed.current
  const fresh = c.reset !== reset
  const base = fresh ? emptyLinger() : c.st
  const next = sessions
    ? stepLinger(base, sessions, groupOf, Date.now(), {
        first: fresh || !c.primed,
        reduced: reduced()
      })
    : base

  useLayoutEffect(() => {
    committed.current = { st: next, reset, primed: committed.current.primed || !!sessions }
  })
  const end = nextLingerEnd(next)
  useEffect(() => {
    if (end === null) return
    const t = window.setTimeout(bump, Math.max(30, end - Date.now() + 20))
    return () => window.clearTimeout(t)
  }, [end])
  return next
}
