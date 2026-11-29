import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import {
  AGENTS_MIN,
  CHAT_MIN,
  CHAT_WIDTH_KEY,
  KEY_STEP,
  chatMax,
  clampChat
} from '../../../shared/conductor-split'

/**
 * The drag handle in the gutter between the Conductor chat card and the agents list. It sits
 * over the agents column's left edge (the gutter the wires cross), so the trunk that reaches the
 * chat card's edge moves with it. Width is kept per Mac (localStorage), not per project.
 * Drag, arrow keys (16 px), Home / End / Enter / double-click reset to the default share.
 */
export function ConductorSplitHandle({
  chatRef,
  splitRef,
  onChange
}: {
  chatRef: RefObject<HTMLDivElement | null>
  splitRef: RefObject<HTMLDivElement | null>
  /** The new chat width in px, or null for the default. */
  onChange: (px: number | null) => void
}): React.JSX.Element {
  const [dragging, setDragging] = useState(false)
  const [now, setNow] = useState(0)
  const [max, setMax] = useState(CHAT_MIN + AGENTS_MIN)
  const drag = useRef<{ x: number; w: number } | null>(null)

  const total = (): number => {
    const el = splitRef.current
    if (!el) return 0
    const cs = getComputedStyle(el)
    return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
  }
  const measure = useCallback((): void => {
    const w = chatRef.current?.getBoundingClientRect().width ?? 0
    setNow(Math.round(w))
    setMax(chatMax(total()))
  }, [chatRef])
  useEffect(() => {
    measure()
    const el = splitRef.current
    if (!el) return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure, splitRef])

  // Native views (page, simulator) follow the layout by measuring: tell them as it moves.
  const moved = (): void => {
    window.dispatchEvent(new CustomEvent('cove:layout-moved'))
    requestAnimationFrame(() => {
      measure()
      window.dispatchEvent(new CustomEvent('cove:layout-moved'))
    })
  }
  const set = (px: number, save: boolean): void => {
    const w = clampChat(px, total())
    onChange(w)
    if (save) localStorage.setItem(CHAT_WIDTH_KEY, String(w))
    moved()
  }
  const reset = (): void => {
    localStorage.removeItem(CHAT_WIDTH_KEY)
    onChange(null)
    moved()
  }
  const current = (): number => chatRef.current?.getBoundingClientRect().width ?? now

  return (
    <div
      className={`cd-split-handle${dragging ? ' dragging' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the chat and the agents"
      aria-valuemin={CHAT_MIN}
      aria-valuemax={max}
      aria-valuenow={now}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      data-testid="conductor-split-handle"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, w: current() }
        setDragging(true)
        document.body.classList.add('cd-resizing')
      }}
      onPointerMove={(e) => {
        if (!drag.current) return
        set(drag.current.w + e.clientX - drag.current.x, false)
      }}
      onPointerUp={(e) => {
        if (!drag.current) return
        set(drag.current.w + e.clientX - drag.current.x, true)
        drag.current = null
        setDragging(false)
        document.body.classList.remove('cd-resizing')
      }}
      onPointerCancel={() => {
        drag.current = null
        setDragging(false)
        document.body.classList.remove('cd-resizing')
      }}
      onDoubleClick={reset}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          set(current() + (e.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP), true)
        } else if (e.key === 'Home' || e.key === 'End' || e.key === 'Enter') {
          e.preventDefault()
          reset()
        }
      }}
    />
  )
}
