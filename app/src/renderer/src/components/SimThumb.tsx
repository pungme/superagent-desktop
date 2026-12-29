import { useEffect, useRef, useState } from 'react'
import { openSimModal, useSimHolders } from '../lib/sim-holders'
import { onSimTurn, readSimTurn } from '../lib/sim-orientation'
import { deviceWord } from '../../../shared/sim-handoff'
import { deviceShape, hasTop, type Turn } from '../../../shared/device-frame'
import { DeviceFrame } from './DeviceFrame'
import './sim-thumb.css'

/**
 * A running simulator on an agent's card in the Conductor: a small picture of the device the agent
 * holds, nothing at all for an agent without one. Click: the bigger simulator in a modal.
 *
 * Cost: a still every 3 s (never a stream), only while this card is actually on screen and the page
 * is visible, and not while its modal is open (the modal has the live view). One shared grab per
 * device in main, so two cards or a card and a float never double it.
 */
export function SimThumb({ chatId }: { chatId: string }): React.JSX.Element | null {
  const holder = useSimHolders()[chatId]
  const ref = useRef<HTMLButtonElement>(null)
  const [frame, setImg] = useState<{ udid: string; url: string; w: number; h: number } | null>(null)
  const [onScreen, setOnScreen] = useState(false)
  const [modal, setModal] = useState(false)
  const udid = holder?.udid

  const img = frame?.udid === udid ? frame : null

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setOnScreen(!!e?.isIntersecting), {
      threshold: 0.2
    })
    io.observe(el)
    return () => io.disconnect()
  }, [udid])

  useEffect(() => {
    const on = (e: Event): void => setModal((e as CustomEvent).detail?.open === chatId)
    window.addEventListener('cove:sim-modal-state', on)
    return () => window.removeEventListener('cove:sim-modal-state', on)
  }, [chatId])

  const live = !!udid && onScreen && !modal
  useEffect(() => {
    if (!live || !udid) return
    let alive = true
    const grab = (): void => {
      if (document.hidden) return
      void window.cove.simThumb?.(udid).then((f) => {
        if (alive && f)
          setImg((p) =>
            p?.udid === udid && p.url === f.url ? p : { udid, url: f.url, w: f.width, h: f.height }
          )
      })
    }
    grab()
    const t = setInterval(grab, 3000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [live, udid])

  const shape = deviceShape(holder?.model || holder?.name || '', img?.w ?? 0, img?.h ?? 0)
  // The picture says a device is on its side, not which way. A turn made in Superagent, or read by
  // the live pane, is heard at once. For the rest it is asked, only where it shows (the island's end,
  // the Home button's), now and then: main compares two screenshots for the answer.
  const sideways = !!img && img.w > img.h
  const ask = live && sideways && hasTop(shape) ? udid : undefined
  const [turned, setTurned] = useState<{ udid: string; turn: Turn } | null>(null)
  useEffect(
    () =>
      onSimTurn((u, turn) => {
        if (u !== udid) return
        // Upright: whichever side it lies on next is not known yet.
        setTurned((p) =>
          turn === 'portrait' ? null : p?.udid === u && p.turn === turn ? p : { udid: u, turn }
        )
      }),
    [udid]
  )
  useEffect(() => {
    if (!ask) return
    // A check that fell while the window was hidden is made up for when it shows again.
    let missed = false
    const check = (): void => {
      missed = document.hidden
      if (!missed) void readSimTurn(ask)
    }
    const shown = (): void => {
      if (missed && !document.hidden) check()
    }
    check()
    const t = setInterval(check, 30_000)
    document.addEventListener('visibilitychange', shown)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [ask])

  if (!holder) return null
  const turn = !sideways ? 'portrait' : turned?.udid === udid ? turned.turn : null
  return (
    <button
      ref={ref}
      className={`cr-sim ${sideways ? 'is-landscape' : 'is-portrait'}`}
      data-testid="conductor-sim-thumb"
      title="Open the simulator bigger"
      onClick={() => openSimModal(chatId)}
    >
      <DeviceFrame shape={shape} turn={turn} small className="cr-sim-device">
        {img && <img src={img.url} alt="" draggable={false} />}
      </DeviceFrame>
      <span className="cr-sim-label">
        <span>
          <span className="cr-sim-dot" aria-hidden="true" />
          {deviceWord(holder.name)} running
        </span>
        <span className="cr-sim-hint">Click to open</span>
      </span>
    </button>
  )
}
