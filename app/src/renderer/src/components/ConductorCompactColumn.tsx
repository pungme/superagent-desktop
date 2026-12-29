import { useEffect, useMemo, useRef, useState } from 'react'
import { ConductorPanel } from './ConductorPanel'
import {
  COMPACT_DEFAULT,
  COMPACT_FLOOR,
  COMPACT_MAX,
  COMPACT_WIDTH_KEY,
  KEY_STEP,
  clampCompact,
  compactSlim,
  readCompactWidth
} from '../../../shared/conductor-split'
import { columnsRoom } from '../lib/desk-tabs'

/**
 * The agents as compact cards, in a column right of the Conductor chat while a page, To-dos or
 * Files take the desk (view | Conductor | agents). Its left edge drags (arrow keys, double-click
 * resets); the width is kept per Mac. Narrower than COMPACT_MIN the cards show tile and title only.
 */
export function ConductorCompactColumn({
  workspaceId,
  aside = false,
  live = true
}: {
  workspaceId: string
  /** On screen (a hidden column holds still: ConductorPanel's `live`). */
  live?: boolean
  /** No room beside the chat: the column takes no space but stays mounted, so coming back is instant. */
  aside?: boolean
}): React.JSX.Element {
  const [width, setWidth] = useState(() =>
    readCompactWidth(localStorage.getItem(COMPACT_WIDTH_KEY))
  )
  const [dragging, setDragging] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  // The row it sits in (view + chat + this), so a small window holds it to a share of that.
  const [rowW, setRowW] = useState(Infinity)
  useEffect(() => {
    const row = ref.current?.parentElement
    if (!row) return
    // The file tree sits in the same row but is not the chat's or the view's room: leave it out, or
    // Files + To-dos hand this column space the chat's composer needs (it covered Attach/Mic/Send).
    // So do the tabs' strip and the divider between the view and the chat (2026-12-28: a column
    // dragged wide lay over the chat's right end).
    const measure = (): void => {
      const tree = row.querySelector<HTMLElement>(':scope > .files-side')?.offsetWidth ?? 0
      const strip = row.querySelector<HTMLElement>(':scope > .desk-tabs')?.offsetWidth ?? 0
      setRowW(row.clientWidth ? columnsRoom(row.clientWidth, tree, strip) : Infinity)
    }
    const ro = new ResizeObserver(measure)
    ro.observe(row)
    // Opening or dragging the tree resizes its siblings, not the row.
    const main = row.querySelector(':scope > .split-main')
    if (main) ro.observe(main)
    return () => ro.disconnect()
  }, [])

  // Native views (the page, the simulator) follow the layout by measuring: tell them it moved.
  const moved = (): void => {
    window.dispatchEvent(new CustomEvent('cove:layout-moved'))
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('cove:layout-moved')))
  }
  const set = (px: number, save: boolean): void => {
    const w = clampCompact(px, rowW)
    setWidth(w)
    if (save) localStorage.setItem(COMPACT_WIDTH_KEY, String(w))
    moved()
  }
  // Appearing and going changes the page's room too.
  useEffect(() => {
    moved()
    return moved
  }, [])
  const firstAside = useRef(true)
  useEffect(() => {
    if (firstAside.current) firstAside.current = false
    else moved()
  }, [aside])

  const onDown = (e: React.PointerEvent): void => {
    e.preventDefault()
    const x0 = e.clientX
    const w0 = ref.current?.getBoundingClientRect().width ?? width
    setDragging(true)
    let last = w0
    const move = (ev: PointerEvent): void => {
      last = w0 - (ev.clientX - x0)
      set(last, false)
    }
    const up = (): void => {
      setDragging(false)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      set(last, true)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const onKey = (e: React.KeyboardEvent): void => {
    const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP
    if (e.key === 'ArrowLeft') set(width + step, true)
    else if (e.key === 'ArrowRight') set(width - step, true)
    else if (e.key === 'Home' || e.key === 'Enter') set(COMPACT_DEFAULT, true)
    else return
    e.preventDefault()
  }
  const shown = clampCompact(width, rowW)
  // The column's own width (the row it sits in, the drag) changes often; the agent list inside it does
  // not depend on it, so the same element lets React skip it. Without this, opening Files re-ran
  // ~4000 components of the list (Files open 164 → 355 ms).
  const panel = useMemo(
    () => <ConductorPanel workspaceId={workspaceId} mini live={live} />,
    [workspaceId, live]
  )

  return (
    <div
      ref={ref}
      className={`cd-compact-col${compactSlim(shown) ? ' slim' : ''}${dragging ? ' dragging' : ''}`}
      style={aside ? { display: 'none' } : { flexBasis: shown, width: shown }}
      data-testid="conductor-compact"
    >
      <div
        className="cd-compact-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the agents column"
        aria-valuemin={COMPACT_FLOOR}
        aria-valuemax={COMPACT_MAX}
        aria-valuenow={shown}
        tabIndex={0}
        title="Drag to resize · double-click to reset"
        data-testid="conductor-compact-handle"
        onPointerDown={onDown}
        onDoubleClick={() => set(COMPACT_DEFAULT, true)}
        onKeyDown={onKey}
      />
      {panel}
    </div>
  )
}
