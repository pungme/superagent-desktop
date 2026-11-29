import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { nextReveal, OPEN_MS, wholeWords } from './stream-words'

/**
 * What to show of a reply that is being written. The text arrives in bursts;
 * this follows it at an even pace (nextReveal), a frame at a time, and goes on
 * for the moment it takes to catch up after the last of it has arrived.
 * A message that was already whole when it was drawn is simply shown.
 */
export function useArrivingText(
  text: string,
  streaming: boolean
): { text: string; arriving: boolean } {
  // From where it is now: a reply already part-written when this row is drawn
  // (the chat was opened mid-turn, or the row scrolled back into view) is not
  // played again from its first word.
  const [shown, setShown] = useState(text.length)
  // The same, for the frame loop to step from without waiting for a render.
  const shownRef = useRef(shown)
  useLayoutEffect(() => {
    shownRef.current = shown
  }, [shown])
  const [everStreamed, setEverStreamed] = useState(streaming)
  if (streaming && !everStreamed) setEverStreamed(true)
  const target = useRef(text)
  // When the reply last grew: just now means a burst may have ended mid-word.
  const grewAt = useRef(0)
  if (target.current !== text) grewAt.current = performance.now()
  target.current = text
  const live = useRef(streaming)
  live.current = streaming
  const behind = shown < text.length
  const running = everStreamed && (streaming || behind)
  useEffect(() => {
    if (!running) return
    // For someone who asked for less motion, the words simply appear.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(target.current.length)
      return
    }
    // Frames only while there is something to reveal. It used to ask for one every frame for as long
    // as the agent streamed, caught up or not, in every mounted chat (each chat stays mounted, on
    // screen or not): fifteen working agents were fifteen loops at 60 frames a second. Caught up, it
    // stops; new text starts it again (this effect runs on every change of `text`), and a word held
    // back at the end of a burst gets one wake-up when it may show.
    let raf = 0
    let wake = 0
    let last = performance.now()
    const tick = (now: number): void => {
      const dt = now - last
      last = now
      const open = live.current && now - grewAt.current < OPEN_MS
      const next = nextReveal(shownRef.current, target.current, dt, open)
      shownRef.current = next
      setShown(next)
      if (next >= target.current.length) return
      if (open && next >= wholeWords(target.current, true)) {
        wake = window.setTimeout(
          () => {
            last = performance.now()
            raf = requestAnimationFrame(tick)
          },
          Math.max(16, OPEN_MS - (now - grewAt.current))
        )
        return
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(wake)
    }
  }, [running, text])
  // Reduced motion: never behind, so nothing is held back while it streams.
  useEffect(() => {
    if (running && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      setShown(text.length)
  }, [running, text])
  if (!running) return { text, arriving: false }
  return { text: shown >= text.length ? text : text.slice(0, shown), arriving: true }
}
