import { useLayoutEffect, useRef, type RefObject } from 'react'
import { isAsleep, onSight } from './sight'

/** A change, never a mount. Only opacity: focus, hit targets, layout and native
 * pane bounds stay where they are. No observer, timer or idle frame loop. */
export function useMotionChange(ref: RefObject<HTMLElement | null>, value: unknown): void {
  const previous = useRef(value)
  useLayoutEffect(() => {
    const changed = !Object.is(previous.current, value)
    previous.current = value
    const el = ref.current
    if (
      !changed || !el || document.hidden ||
      document.documentElement.classList.contains('app-asleep') ||
      !el.checkVisibility() || matchMedia('(prefers-reduced-motion: reduce)').matches
    ) return
    const style = getComputedStyle(el)
    const duration = parseFloat(style.getPropertyValue('--motion-normal')) || 0
    if (!duration) return
    const animation = el.animate([{ opacity: 0.72 }, { opacity: 1 }], {
      duration,
      easing: style.getPropertyValue('--motion-ease').trim()
    })
    animation.id = 'motion-change'
    const off = onSight(() => {
      if (isAsleep()) animation.cancel()
    })
    animation.onfinish = off
    animation.oncancel = off
    return () => {
      off()
      animation.cancel()
    }
  }, [ref, value])
}
