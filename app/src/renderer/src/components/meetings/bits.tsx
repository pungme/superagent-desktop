import { useEffect, useRef, useState } from 'react'

const PATHS = {
  wave: 'M2 8h1.5M5 5v6M8 2.500v11M11 5v6M12.500 8H14',
  text: 'M3 4h10M3 8h10M3 12h6',
  globe: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2 8h12M8 2c2 2 2.500 4 2.500 6S10 12 8 14c-2-2-2.500-4-2.500-6S6 4 8 2z',
  search: 'M7 2.500a4.500 4.500 0 1 0 0 9 4.500 4.500 0 0 0 0-9zM10.500 10.500l3 3',
  check: 'M3.500 8.500l3 3 6-7',
  circle: 'M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3z',
  ask: 'M5.800 6a2.200 2.200 0 1 1 3.300 1.900C8.300 8.400 8 8.800 8 9.600M8 12.300v.01',
  mail: 'M2 4.500h12v8H2zM2.300 5l5.700 4 5.700-4',
  copy: 'M5.500 5.500h7v8h-7zM3.500 10.500v-8h7',
  play: 'M5 3.200v9.600l7.500-4.800z',
  pause: 'M5.500 3.500v9M10.500 3.500v9',
  more: 'M3.500 8h.01M8 8h.01M12.500 8h.01',
  board: 'M2.500 3h11v10h-11zM6.200 3v10M9.800 3v10',
  agent: 'M8 2.500l1.300 3.700L13 7.500 9.300 8.800 8 12.500 6.700 8.800 3 7.500l3.700-1.300z',
  mic: 'M8 2a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0V4a2 2 0 0 0-2-2zM3.800 7.500a4.200 4.200 0 0 0 8.400 0M8 11.700V14',
  people: 'M6 3.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM2.500 13c0-2.200 1.500-3.500 3.500-3.500S9.500 10.800 9.500 13M10.500 4a1.800 1.800 0 0 1 0 3.500M11.300 9.700c1.400.3 2.200 1.500 2.200 3.300'
}
export function Icon({ is }: { is: keyof typeof PATHS }): React.JSX.Element {
  return (
    <svg className={`mt-ic ${is}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[is]} />
    </svg>
  )
}

export function CopyButton({ text, quiet, label = 'Copy' }: { text: string; quiet?: boolean; label?: string }): React.JSX.Element {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const t = setTimeout(() => setDone(false), 1600)
    return () => clearTimeout(t)
  }, [done])
  return (
    <button className={quiet ? 'mt-link' : 'mt-bt'} onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true))}>
      {!quiet && <Icon is={done ? 'check' : 'copy'} />} {done ? 'Copied' : label}
    </button>
  )
}

/** Something did not work: what, in one sentence, and the one button that helps. */
export function Trouble({ text, fix, onClose, children }: { text: string; fix?: 'mic'; onClose?: () => void; children?: React.ReactNode }): React.JSX.Element {
  return (
    <div className="mt-trouble" role="alert" data-testid="meetings-trouble">
      <p>{text}</p>
      {fix === 'mic' && (
        <button className="mt-bt" onClick={() => void window.cove.micOpenSettings()}>
          Open System Settings
        </button>
      )}
      {children}
      {onClose && !fix && (
        <button className="mt-link" onClick={onClose}>
          OK
        </button>
      )}
    </div>
  )
}

const BARS = 56
/** A side's sound as it moves: the last seconds, newest on the right. */
export function SoundLine({ level, off }: { level: number; off?: boolean }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const now = useRef(0)
  useEffect(() => {
    now.current = off ? 0 : level
  }, [level, off])
  useEffect(() => {
    const c = canvas.current
    const g = c?.getContext('2d')
    if (!c || !g) return
    const past = new Array<number>(BARS).fill(0)
    let smooth = 0
    let last = 0
    let raf = 0
    const draw = (t: number): void => {
      raf = requestAnimationFrame(draw)
      if (t - last < 60) return
      last = t
      smooth += (now.current - smooth) * 0.55
      past.push(smooth)
      past.shift()
      const r = devicePixelRatio
      const [w, h] = [c.clientWidth * r, c.clientHeight * r]
      if (c.width !== w || c.height !== h) Object.assign(c, { width: w, height: h })
      g.clearRect(0, 0, w, h)
      g.fillStyle = getComputedStyle(c).color
      const step = w / BARS
      const bar = Math.max(2 * r, step * 0.5)
      past.forEach((v, i) => {
        const tall = Math.max(bar, (Math.max(0, v - 12) / 80) * h)
        g.globalAlpha = 0.25 + 0.75 * (i / BARS)
        g.beginPath()
        g.roundRect(i * step + (step - bar) / 2, (h - Math.min(tall, h)) / 2, bar, Math.min(tall, h), bar / 2)
        g.fill()
      })
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])
  return <canvas ref={canvas} className="mt-line" aria-hidden="true" />
}

export function Sheet({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="mt-over" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="mt-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
          e.preventDefault()
          e.stopPropagation()
          close()
        }}
      >
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  )
}
