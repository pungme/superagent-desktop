/** How dragging to reorder feels, the same for the project strip's icons and the browser's tabs. */
import { PointerSensor, useSensor, useSensors } from '@dnd-kit/core'

export const SLIDE = { duration: 160, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
export const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

/** A press that moves less than 5 px stays a click. Esc puts a carried item back. */
export function useDragSensors(): ReturnType<typeof useSensors> {
  return useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
}
