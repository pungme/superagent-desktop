import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/** Closes the gap to `target` by a fraction each ms — frame-rate independent,
 *  so it looks the same whether the tab is doing 30fps or 120fps. */
export function stepToward(current: number, target: number, dtMs: number, speed = 6): number {
  const factor = 1 - Math.exp((-dtMs / 1000) * speed)
  const next = current + (target - current) * factor
  return Math.abs(target - next) < 1 ? target : next
}

/** Whether a number still has a way to go (null on either side: it lands at once). */
export function moving(current: number | null, target: number | null): boolean {
  return current !== null && target !== null && current !== target
}

/**
 * A number that eases toward whatever `target` becomes, instead of jumping —
 * the live token count updates several times a second while a reply streams,
 * and each jump read as choppy rather than counting up.
 *
 * First appearance (and any decrease — tokens don't really go backwards
 * mid-turn, but if the target ever does drop, snapping reads better than
 * visibly counting down) lands immediately; every increase after that eases.
 */
export function useAnimatedNumber(target: number | null): number | null {
  const [display, setDisplay] = useState<number | null>(target)
  // Gives the tick loop below a current value to read without restarting it
  // every time target changes (it updates several times a second mid-stream).
  const targetRef = useRef(target)
  useEffect(() => {
    targetRef.current = target
  }, [target])

  // Snap instead of animating on first appearance or any decrease — adjusted
  // during render (the codebase's usual "state changed on a prop change"
  // idiom), not in an effect.
  const [seenTarget, setSeenTarget] = useState(target)
  if (seenTarget !== target) {
    setSeenTarget(target)
    if (target === null || display === null || target < display) setDisplay(target)
  }

  // The value on screen, for the loop to step from without waiting for a render.
  const shown = useRef(display)
  useLayoutEffect(() => {
    shown.current = display
  }, [display])

  // Frames only while it is moving. It used to ask for a frame every frame for as long as the number
  // was on screen, arrived or not: a 60-a-second loop that kept the renderer and the GPU helper awake
  // (measured as the GPU helper's display link never stopping in an idle, hidden window).
  useEffect(() => {
    if (!moving(shown.current, target)) return
    let raf = 0
    let last = 0
    const tick = (t: number): void => {
      const dt = last ? t - last : 16
      last = t
      const tgt = targetRef.current
      const d = shown.current
      const next = tgt === null || d === null ? tgt : stepToward(d, tgt, dt)
      shown.current = next
      setDisplay(next)
      if (moving(next, tgt)) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target])

  return display
}
