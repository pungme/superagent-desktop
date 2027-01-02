import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PAUSE_MS } from '../../../shared/decisions'

/** Whether a press may count: the pause is over, and it began after it was. */
export function pressCounts(p: { now: number; readyAt: number; downAt: number | null; pointer: boolean }): boolean {
  if (p.now < p.readyAt) return false
  return !p.pointer || (p.downAt != null && p.downAt >= p.readyAt)
}

/**
 * What a pause is for: this decision, shown by this pointer, and whether the window has the whole of it. A
 * login's card can come later than its place in the walk (a window loaded anew): its buttons are new then,
 * and wait like those of a card that just came.
 */
export function pauseFor(id: string, flash: unknown, whole: boolean): string {
  return `${id}|${flash}|${whole ? 'whole' : 'coming'}`
}

/**
 * A card that just took another one's place takes no answer for a moment (`what` changed): a fast second
 * click, or one meant for what stood there before, must not answer it. A press in that time does nothing and
 * starts the moment again. Everything inside the box these handlers sit on is covered, whatever it is.
 */
export function usePressPause(what: string | null): {
  waiting: boolean
  /** Bumped at each start, so the line along the top runs again. */
  round: number
  /** For an answer that comes by a key: false, and the pause starts again, when it is too soon. */
  ready: () => boolean
  handlers: {
    onPointerDownCapture: () => void
    onClickCapture: (e: React.MouseEvent) => void
    onSubmitCapture: (e: React.FormEvent) => void
  }
} {
  const readyAt = useRef(Infinity)
  const downAt = useRef<number | null>(null)
  const [round, setRound] = useState(0)
  const [waiting, setWaiting] = useState(true)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const frame = useRef(0)
  const count = useCallback(() => {
    readyAt.current = performance.now() + PAUSE_MS
    downAt.current = null
    setWaiting(true)
    setRound((n) => n + 1)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setWaiting(false), PAUSE_MS)
  }, [])
  const begin = useCallback(() => {
    readyAt.current = Infinity
    setWaiting(true)
    clearTimeout(timer.current)
    cancelAnimationFrame(frame.current)
    // Counted from the frame that shows the card, not from when it was made: a window that hung in between let the
    // pause run out unseen, and a press counted while the card was still sliding in.
    frame.current = requestAnimationFrame(count)
  }, [count])
  /** Pressed too soon. Before the card was ever shown there is nothing to start again: it counts from there. */
  const again = useCallback(() => {
    if (readyAt.current !== Infinity) count()
  }, [count])
  // Before it is painted: there is no frame in which the new card stands there and takes a press.
  useLayoutEffect(() => {
    if (what) begin()
  }, [what, begin])
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      cancelAnimationFrame(frame.current)
    },
    []
  )
  const ready = useCallback((): boolean => {
    if (performance.now() >= readyAt.current) return true
    again()
    return false
  }, [again])
  return {
    waiting,
    round,
    ready,
    handlers: {
      onPointerDownCapture: () => {
        downAt.current = performance.now()
      },
      onClickCapture: (e) => {
        const ok = pressCounts({
          now: performance.now(),
          readyAt: readyAt.current,
          downAt: downAt.current,
          pointer: e.detail > 0
        })
        downAt.current = null
        if (ok) return
        e.preventDefault()
        e.stopPropagation()
        again()
      },
      onSubmitCapture: (e) => {
        if (ready()) return
        e.preventDefault()
        e.stopPropagation()
      }
    }
  }
}
