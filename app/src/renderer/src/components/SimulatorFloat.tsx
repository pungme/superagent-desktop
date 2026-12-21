import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  busyWords,
  clampPlace,
  dismissSimFloat,
  floatOffKey as offKey,
  HEADER_H,
  miniBox,
  PANEL_HEAD_H,
  panelBox,
  readPanel,
  readPlace,
  type FloatPlace,
  type PanelPlace
} from '../lib/sim-float'
import { setSimPanelChat, simPanelChat } from '../lib/sim-holders'
import { SimulatorPane } from './SimulatorPane'
import './sim-float.css'

type Busy = Awaited<ReturnType<Window['cove']['simBusyState']>>

const PLACE_KEY = 'cove.simFloatPlace'
/** The big panel's own place and height, one for every conversation (like a window's). */
const PANEL_KEY = 'cove.simPanelPlace'

/**
 * The conversation's simulator as a small live window that floats over the app, and a bigger floating
 * panel you work the device in. Neither blocks anything: no backdrop, the chat, its message box and
 * the Conductor's agents stay usable beside them ("it should be floating, not blocked the whole
 * view"). The panel is dragged by its header and resized from its lower-left corner; both keep their
 * place. ONE SimulatorPane stays mounted for both sizes: expanding and shrinking only change the box
 * it sits in (the native screen layer follows the box), so there is no re-attach and no animation to
 * jank. Shown while the docked pane is closed.
 *
 * Cost control: the stream/layer only runs while the page is visible; the busy poll is one cheap
 * IPC every few seconds, and drag moves the box with a style write, not a React render.
 */
export function SimulatorFloat({
  chatId,
  workspaceId,
  active,
  panelOnly = false,
  onDone
}: {
  chatId: string
  workspaceId: string
  active: boolean
  /** Opened from an agent's card in the Conductor: only the big panel, and it ends with onDone. */
  panelOnly?: boolean
  onDone?: () => void
}): React.JSX.Element | null {
  const [busy, setBusy] = useState<Busy>({ mine: null, waiting: null, free: [] })
  const [mode, setMode] = useState<'mini' | 'panel'>(panelOnly ? 'panel' : 'mini')
  const [aspect, setAspect] = useState<{ w: number; h: number } | null>(null)
  const [place, setPlace] = useState<FloatPlace>(() => readPlace(localStorage.getItem(PLACE_KEY)))
  const [win, setWin] = useState({ w: window.innerWidth, h: window.innerHeight })
  const [panel, setPanel] = useState<PanelPlace>(() =>
    readPanel(localStorage.getItem(PANEL_KEY), { w: window.innerWidth, h: window.innerHeight })
  )
  // The Conductor's panel shows this conversation's device: this desk's own float steps aside, so one
  // device never has two screens fighting over its native layer.
  const [inConductor, setInConductor] = useState(() => !panelOnly && simPanelChat() === chatId)
  useEffect(() => {
    if (panelOnly) return
    const on = (e: Event): void => setInConductor((e as CustomEvent).detail?.open === chatId)
    window.addEventListener('cove:sim-modal-state', on)
    return () => window.removeEventListener('cove:sim-modal-state', on)
  }, [chatId, panelOnly])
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
  const shown = active && !inConductor && (hasPane || showBusyCard) && (panelOnly || off !== stamp)
  const shrink = (): void => (panelOnly ? onDone?.() : setMode('mini'))

  // Esc shrinks the panel back, but only while the person works in it: it floats beside the chat, and
  // an Esc in the message box or the agents list belongs to them.
  useEffect(() => {
    if (mode !== 'panel') return
    const k = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const a = document.activeElement
      if (!a || !boxRef.current?.contains(a)) return
      e.preventDefault()
      shrink()
    }
    // Capture: before the Conductor's own Esc (back to the agents) sees it.
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [mode, panelOnly, onDone])

  if (!shown) return null

  const big = mode === 'panel'
  const box = showBusyCard
    ? big
      ? { w: 460, h: 140 + Math.min(busy.free.length, 5) * 44 + 120 }
      : { w: 250, h: 196 }
    : big
      ? panelBox(aspect, panel.h, win)
      : miniBox(aspect)
  const spot = clampPlace(big ? panel : place, box, win)

  const moved = (): void => {
    window.dispatchEvent(new Event('cove:layout-moved'))
  }

  /** Drag: the small preview anywhere, the panel by its header (its screen is the device's). */
  const onDown = (e: React.PointerEvent): void => {
    const t = e.target as HTMLElement
    if (e.button !== 0 || t.closest('button')) return
    if (big && !t.closest('.sim-float-head')) return
    const el = boxRef.current
    if (!el) return
    const sx = e.clientX
    const sy = e.clientY
    const start = spot
    let dragged = false
    let last = start
    let raf = 0
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - sx
      const dy = ev.clientY - sy
      if (!dragged && Math.hypot(dx, dy) < 4) return
      dragged = true
      last = clampPlace({ right: start.right - dx, top: start.top + dy }, box, win)
      el.style.right = `${last.right}px`
      el.style.top = `${last.top}px`
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0
          moved()
        })
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      if (dragged) {
        if (big) {
          const next = { ...panel, right: last.right, top: last.top }
          setPanel(next)
          localStorage.setItem(PANEL_KEY, JSON.stringify(next))
        } else {
          setPlace(last)
          localStorage.setItem(PLACE_KEY, JSON.stringify(last))
        }
        moved()
      } else if (!big && t.closest('.sim-float-hit, .sim-float-busy')) {
        setMode('panel')
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  /**
   * Resize from the lower-left corner: the right edge stays put, the panel grows left and down, and
   * its width follows the device's shape, so the corner stays under the pointer.
   */
  const onResize = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const sx = e.clientX
    const sy = e.clientY
    const start = { ...panel, right: spot.right, top: spot.top, h: box.h }
    const perW = box.h / box.w
    let last = start
    let raf = 0
    const move = (ev: PointerEvent): void => {
      const byY = ev.clientY - sy
      const byX = (sx - ev.clientX) * perW
      const dh = Math.abs(byY) >= Math.abs(byX) ? byY : byX
      const fit = panelBox(aspect, start.h + dh, win)
      last = { ...start, h: fit.h, ...clampPlace(start, fit, win) }
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0
          setPanel(last)
          moved()
        })
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      cancelAnimationFrame(raf)
      setPanel(last)
      localStorage.setItem(PANEL_KEY, JSON.stringify(last))
      requestAnimationFrame(moved)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const close = (): void => {
    if (panelOnly) return onDone?.()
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
      <div
        ref={boxRef}
        className={`sim-float ${big ? 'is-panel' : 'is-mini'}${showBusyCard ? ' is-busy' : ''}`}
        data-testid="sim-float"
        data-mode={mode}
        style={{ right: spot.right, top: spot.top, width: box.w, height: box.h }}
        onPointerDown={onDown}
        role={big ? 'dialog' : undefined}
        aria-modal={big ? false : undefined}
        // A click in the panel puts the keyboard here, so its Esc shrinks it; the app's keys stay theirs.
        tabIndex={big ? -1 : undefined}
        aria-label="Simulator"
      >
        <div className="sim-float-head" style={{ height: big ? PANEL_HEAD_H : HEADER_H }}>
          <span className="sim-float-title">{title}</span>
          {big ? (
            <button
              className="sim-float-btn"
              data-testid="sim-float-shrink"
              title={
                panelOnly
                  ? 'Close the simulator (Esc)'
                  : 'Shrink back to the floating preview (Esc)'
              }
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
              onClick={() => setMode('panel')}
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
            bare={!big}
            mini={!big}
            visible={pageVisible}
            workspaceId={workspaceId}
            chatId={chatId}
            onAspect={(w, h) => setAspect((a) => (a && a.w === w && a.h === h ? a : { w, h }))}
          />
        ) : (
          <BusyCard busy={busy} chatId={chatId} modal={big} onTaken={() => void poll()} />
        )}
        {hasPane && !big && <div className="sim-float-hit" title="Click to expand" />}
        {big && !showBusyCard && (
          <div
            className="sim-float-resize"
            data-testid="sim-float-resize"
            title="Drag to resize"
            onPointerDown={onResize}
          />
        )}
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

/** The Conductor's one floating panel: an agent card's simulator, opened bigger (lib/sim-holders `openSimModal`). */
export function SimModalHost({ workspaceId }: { workspaceId: string }): React.JSX.Element | null {
  const [chat, setChat] = useState<string | null>(null)
  useEffect(() => {
    const on = (e: Event): void => setChat((e as CustomEvent).detail?.chatId ?? null)
    window.addEventListener('cove:sim-modal', on)
    return () => window.removeEventListener('cove:sim-modal', on)
  }, [])
  useEffect(() => {
    setSimPanelChat(chat)
  }, [chat])
  useEffect(() => () => setSimPanelChat(null), [])
  const done = useCallback(() => setChat(null), [])
  if (!chat) return null
  return (
    <SimulatorFloat
      key={chat}
      chatId={chat}
      workspaceId={workspaceId}
      active
      panelOnly
      onDone={done}
    />
  )
}
