import { useEffect, useRef, useState } from 'react'
import { openSimModal, useSimHolders } from '../lib/sim-holders'
import { deviceWord } from '../../../shared/sim-handoff'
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

  if (!holder) return null
  const width = img?.w || (/ipad|duo/i.test(holder.name) ? 3 : 48)
  const height = img?.h || (/ipad|duo/i.test(holder.name) ? 4 : 104)
  const portrait = height >= width
  const aspect = Math.max(width, height) / Math.min(width, height)
  const corner = Math.min(width, height) * (aspect >= 1.95 ? 0.14 : aspect >= 1.6 ? 0 : 0.022)
  return (
    <button
      ref={ref}
      className={`cr-sim ${portrait ? 'is-portrait' : 'is-landscape'}`}
      data-testid="conductor-sim-thumb"
      title="Open the simulator bigger"
      onClick={() => openSimModal(chatId)}
    >
      <span
        className="cr-sim-screen"
        style={{
          aspectRatio: `${width} / ${height}`,
          borderRadius: `${(corner / width) * 100}% / ${(corner / height) * 100}%`
        }}
      >
        {img ? <img src={img.url} alt="" draggable={false} /> : <span className="cr-sim-wait" />}
      </span>
      <span className="cr-sim-label">
        <span className="cr-sim-dot" aria-hidden="true" />
        {deviceWord(holder.name)} running
        <span className="cr-sim-hint">Click to open</span>
      </span>
    </button>
  )
}
