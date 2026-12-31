import { useEffect, useRef, useState } from 'react'
import { approvalKeyAction, fieldHasText, fieldSaysStop, type ApprovalAction } from './approval-keys'

/**
 * The keys of a permission request: listen while it shows and this chat has the keyboard. A field
 * with text keeps its own keys except ⌘⏎, which approves unless the field says only "stop"; Esc denies only while focus is inside `box`; never under a dialog.
 * Returns whether the focused field has text (the hints step back then).
 */
export function usePermissionKeys({
  active,
  requestId,
  several = false,
  box,
  act
}: {
  active: boolean
  requestId: string | null | undefined
  several?: boolean
  box: React.RefObject<HTMLElement | null>
  act: (a: ApprovalAction) => void
}): boolean {
  const actRef = useRef(act)
  useEffect(() => {
    actRef.current = act
  })
  useEffect(() => {
    if (!active || !requestId) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.repeat || e.isComposing) return
      if (document.querySelector('[aria-modal="true"]')) return
      const focus = document.activeElement
      const a = approvalKeyAction(e, {
        typing: fieldHasText(focus),
        saysStop: fieldSaysStop(focus),
        onStrip: !!(focus && box.current?.contains(focus)),
        several
      })
      if (!a) return
      e.preventDefault()
      // One request answers a key: Main's strip and an agent's own card can both be listening.
      e.stopImmediatePropagation()
      actRef.current(a)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, requestId, several, box])

  const [typing, setTyping] = useState(() => fieldHasText(document.activeElement))
  useEffect(() => {
    if (!requestId) return
    const look = (): void => setTyping(fieldHasText(document.activeElement))
    document.addEventListener('focusin', look)
    document.addEventListener('focusout', look)
    // Not in the capture phase: a redraw before the field's own handler puts the old text back, and the first
    // letter is lost ("stop" arrived as "top", 2026-12-30).
    document.addEventListener('input', look)
    return () => {
      document.removeEventListener('focusin', look)
      document.removeEventListener('focusout', look)
      document.removeEventListener('input', look)
    }
  }, [requestId])
  return typing
}
