import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  busyWords,
  clampPlace,
  dismissSimFloat,
  floatOffKey as offKey,
  HEADER_H,
  miniBox,
  modalBox,
  readPlace,
  type FloatPlace
} from '../lib/sim-float'
import { SimulatorPane } from './SimulatorPane'
import './sim-float.css'

type Busy = Awaited<ReturnType<Window['cove']['simBusyState']>>

const PLACE_KEY = 'cove.simFloatPlace'

/**
 * The conversation's simulator as a small live window that floats over the app, and a modal you can
 * work the device in. ONE SimulatorPane stays mounted for both: expanding and shrinking only change
 * the box it sits in (the native screen layer follows the box), so there is no re-attach and no
 * animation to jank. Shown while the docked pane is closed.
 *
 * Cost control: the stream/layer only runs while the page is visible; the busy poll is one cheap
 * IPC every few seconds, and drag moves the box with a style write, not a React render.
 */
export function SimulatorFloat({
  chatId,
  workspaceId,
  active,
  modalOnly = false,
  onDone
}: {
  chatId: string
  workspaceId: string
  active: boolean
  /** Opened from an agent's card in the Conductor: only the modal, and it ends with onDone. */
  modalOnly?: boolean
  onDone?: () => void
}): React.JSX.Element | null {
  const [busy, setBusy] = useState<Busy>({ mine: null, waiting: null, free: [] })
  const [mode, setMode] = useState<'mini' | 'modal'>(modalOnly ? 'modal' : 'mini')
  const [aspect, setAspect] = useState<{ w: number; h: number } | null>(null)
  const [place, setPlace] = useState<FloatPlace>(() => readPlace(localStorage.getItem(PLACE_KEY)))
  const [win, setWin] = useState({ w: window.innerWidth, h: window.innerHeight })
  const [pageVisible, setPageVisible] = useState(!document.hidden)
  const [off, setOff] = useState(() => localStorage.getItem(offKey(chatId)))
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const r = (): void => setWin({ w: window.innerWidth, h: window.innerHeight })
    const v = (): void => setPageVisible(!document.hidden)
    window.addEventListener('resize', r)
    document.addEventListener('visibilitychange', v)
    return () => {
      window.removeEventListener('resize', r)
      document.removeEventListener('visibilitychange', v)
    }
  }, [])

  const poll = useCallback(async (): Promise<void> => {
    const s = await window.cove.simBusyState?.(chatId)
    if (!s) return
    setBusy((prev) =>
      prev.mine === s.mine &&
      prev.waiting?.since === s.waiting?.since &&
      prev.waiting?.kind === s.waiting?.kind &&
      prev.waiting?.holder === s.waiting?.holder &&
      prev.free.length === s.free.length
        ? prev
        : s
    )
  }, [chatId])

  const polling = active && pageVisible
  useEffect(() => {
    if (!polling) return
    const first = setTimeout(() => void poll(), 0)
    const t = setInterval(() => void poll(), 3000)
    return () => {
      clearTimeout(first)
      clearInterval(t)
    }
  }, [polling, poll])

  const waiting = busy.waiting
  const stamp = `${busy.mine ?? ''}|${busy.waiting?.since ?? ''}`
  const hasPane = !!busy.mine
  const showBusyCard = !!waiting && !hasPane
  const shown = active && (hasPane || showBusyCard) && (modalOnly || off !== stamp)
  const shrink = (): void => (modalOnly ? onDone?.() : setMode('mini'))

  // Esc shrinks the modal back.
  useEffect(() => {
    if (mode !== 'modal') return
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') shrink()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [mode, modalOnly, onDone])

  if (!shown) return null

  const modal = mode === 'modal'
  const box = showBusyCard
    ? modal
      ? { w: 460, h: 140 + Math.min(busy.free.length, 5) * 44 + 120 }
      : { w: 250, h: 196 }
    : modal
      ? modalBox(aspect, win)
      : miniBox(aspect)
  const spot = modal
    ? { right: (win.w - box.w) / 2, top: Math.max(8, (win.h - box.h) / 2) }
    : clampPlace(place, box, win)

  const onDown = (e: React.PointerEvent): void => {
    if (modal || e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    const el = boxRef.current
    if (!el) return
    const sx = e.clientX
    const sy = e.clientY
    const start = spot
    let moved = false
    let last = start
    let raf = 0
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - sx
      const dy = ev.clientY - sy
      if (!moved && Math.hypot(dx, dy) < 4) return
      moved = true
      last = clampPlace({ right: start.right - dx, top: start.top + dy }, box, win)
      el.style.right = `${last.right}px`
      el.style.top = `${last.top}px`
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0
          window.dispatchEvent(new Event('cove:layout-moved'))
        })
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      if (moved) {
        setPlace(last)
        localStorage.setItem(PLACE_KEY, JSON.stringify(last))
        window.dispatchEvent(new Event('cove:layout-moved'))
      } else if ((e.target as HTMLElement).closest('.sim-float-hit, .sim-float-busy')) {
        setMode('modal')
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const close = (): void => {
    if (modalOnly) return onDone?.()
    dismissSimFloat(chatId, stamp)
    setOff(stamp)
    setMode('mini')
  }

  const title = showBusyCard
    ? 'Simulator'
    : busy.waiting
      ? `${busy.waiting.device} is busy`
      : 'Simulator'

  const node = (
    <>
      {modal && <div className="sim-float-backdrop" onClick={shrink} />}
      <div
        ref={boxRef}
        className={`sim-float ${modal ? 'is-modal' : 'is-mini'}${showBusyCard ? ' is-busy' : ''}`}
        data-testid="sim-float"
        data-mode={mode}
        style={{ right: spot.right, top: spot.top, width: box.w, height: box.h }}
        onPointerDown={onDown}
        role={modal ? 'dialog' : undefined}
        aria-label="Simulator"
      >
        <div className="sim-float-head" style={{ height: HEADER_H }}>
          <span className="sim-float-title">{title}</span>
          {modal ? (
            <button
              className="sim-float-btn"
              data-testid="sim-float-shrink"
              title="Shrink back to the floating preview (Esc)"
              aria-label="Shrink"
              onClick={shrink}
            >
              ⤡
            </button>
          ) : (
            <button
              className="sim-float-btn"
              data-testid="sim-float-expand"
              title="Expand"
              aria-label="Expand"
              onClick={() => setMode('modal')}
            >
              ⤢
            </button>
          )}
          <button
            className="sim-float-btn"
            data-testid="sim-float-close"
            title="Close the floating simulator"
            aria-label="Close"
            onClick={close}
          >
            ✕
          </button>
        </div>
        {hasPane ? (
          <SimulatorPane
            key={`${chatId}:${busy.mine}`}
            bare={!modal}
            mini={!modal}
            visible={pageVisible}
            workspaceId={workspaceId}
            chatId={chatId}
            onAspect={(w, h) => setAspect((a) => (a && a.w === w && a.h === h ? a : { w, h }))}
          />
        ) : (
          <BusyCard busy={busy} chatId={chatId} modal={modal} onTaken={() => void poll()} />
        )}
        {hasPane && !modal && <div className="sim-float-hit" title="Click to expand" />}
        {hasPane && waiting && (
          <div className="sim-float-wait" data-testid="sim-float-wait">
            {busyWords(waiting).title}: {waiting.holder}
          </div>
        )}
      </div>
    </>
  )
  return createPortal(node, document.body)
}

function BusyCard({
  busy,
  chatId,
  modal,
  onTaken
}: {
  busy: Busy
  chatId: string
  modal: boolean
  onTaken: () => void
}): React.JSX.Element | null {
  const w = busy.waiting
  const [taking, setTaking] = useState<string | null>(null)
  if (!w) return null
  const words = busyWords(w)
  return (
    <div className="sim-float-busy" data-testid="sim-float-busy">
      <div className="sim-float-busy-title">{words.title}</div>
      <div className="sim-float-busy-detail">{words.detail}</div>
      {!modal && busy.free.length > 0 && (
        <div className="sim-float-busy-hint">
          {busy.free.length} other {busy.free.length === 1 ? 'device is' : 'devices are'} free —
          click to choose
        </div>
      )}
      {modal && (
        <div className="sim-float-free" data-testid="sim-float-free">
          {busy.free.length === 0 && (
            <div className="sim-float-busy-hint">No other device is free.</div>
          )}
          {busy.free.slice(0, 5).map((d) => (
            <button
              key={d.udid}
              className="sim-float-free-row"
              disabled={!!taking}
              onClick={() => {
                setTaking(d.udid)
                void window.cove.simTakeFree(chatId, d.udid).then(() => {
                  setTaking(null)
                  onTaken()
                })
              }}
            >
              <span>{d.name}</span>
              <span className="sim-float-free-rt">
                {taking === d.udid
                  ? 'starting…'
                  : d.state === 'Booted'
                    ? 'running'
                    : 'off · starts on click'}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** The Conductor's one modal: an agent card's simulator, opened bigger (lib/sim-holders `openSimModal`). */
export function SimModalHost({ workspaceId }: { workspaceId: string }): React.JSX.Element | null {
  const [chat, setChat] = useState<string | null>(null)
  useEffect(() => {
    const on = (e: Event): void => setChat((e as CustomEvent).detail?.chatId ?? null)
    window.addEventListener('cove:sim-modal', on)
    return () => window.removeEventListener('cove:sim-modal', on)
  }, [])
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('cove:sim-modal-state', { detail: { open: chat } }))
  }, [chat])
  const done = useCallback(() => setChat(null), [])
  if (!chat) return null
  return (
    <SimulatorFloat
      key={chat}
      chatId={chat}
      workspaceId={workspaceId}
      active
      modalOnly
      onDone={done}
    />
  )
}
