import { useId } from 'react'
import {
  cornersCss,
  outerSize,
  screenRect,
  type Corners,
  type DeviceShape,
  type Turn
} from '../../../shared/device-frame'
import './device-frame.css'

/** A rounded rectangle with four different corners. */
function box(x: number, y: number, w: number, h: number, c: Corners): string {
  const [a, b, d, e] = c.map((r) => Math.max(0, Math.min(r, w / 2, h / 2)))
  const arc = (r: number, dx: number, dy: number): string => `a${r} ${r} 0 0 1 ${dx} ${dy}`
  return (
    `M${x + a} ${y}H${x + w - b}${arc(b, b, b)}V${y + h - d}${arc(d, -d, d)}` +
    `H${x + e}${arc(e, -e, -e)}V${y + a}${arc(a, a, -a)}Z`
  )
}

/**
 * A device drawn around its simulator's screen (shared/device-frame.ts has the shapes). The screen goes
 * in as children, into a box of exactly its shape; everything is in shares, so it fits at any size.
 *
 * `small`: a thumbnail. The metal edge is drawn thicker, or it would vanish, and the buttons are left
 * out. `turn` null: on its side, but not known which way: what depends on that is not drawn.
 */
export function DeviceFrame({
  shape: s,
  turn,
  small = false,
  live = false,
  className = '',
  style,
  children
}: {
  shape: DeviceShape
  turn: Turn | null
  small?: boolean
  /** The live pane: its screen turns and rounds itself, and may be drawn above the page by macOS. */
  live?: boolean
  className?: string
  style?: React.CSSProperties
  children?: React.ReactNode
}): React.JSX.Element {
  const metal = useId()
  const held = turn ?? 'left'
  const out = outerSize(s, held)
  const up = outerSize(s, 'portrait')
  const scr = screenRect(s, held)
  const share = (n: number, of: number): string => `${(n / of) * 100}%`
  const rim = small ? Math.max(up.w, up.h) * 0.011 : 4.5
  const inner = s.bodyCorners.map((r) => Math.max(0, r - rim)) as Corners
  // The upright drawing, turned the way the device is held.
  const place =
    held === 'left'
      ? `translate(${out.w} 0) rotate(90)`
      : held === 'right'
        ? `translate(0 ${out.h}) rotate(-90)`
        : undefined
  const view = { viewBox: `0 0 ${out.w} ${out.h}`, 'aria-hidden': true, focusable: false } as const
  const cut = turn && s.cut
  const cx = s.body.l + s.w / 2
  return (
    <span
      className={`df ${className}`}
      data-device={s.kind}
      data-turn={turn ?? 'unknown'}
      style={{ aspectRatio: `${out.w} / ${out.h}`, ...style }}
    >
      <svg className="df-body" {...view}>
        <defs>
          <linearGradient id={metal} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" className="df-metal-a" />
            <stop offset="0.5" className="df-metal-b" />
            <stop offset="1" className="df-metal-a" />
          </linearGradient>
        </defs>
        <g transform={place}>
          {!small &&
            s.buttons.map((b) => (
              <rect
                key={`${b.side}${b.at}`}
                className="df-button"
                rx={2}
                x={b.side === 'l' ? -3 : b.side === 'r' ? up.w - 5 : b.at}
                y={b.side === 't' ? -3 : b.at}
                width={b.side === 't' ? b.len : 8}
                height={b.side === 't' ? 8 : b.len}
              />
            ))}
          <path d={box(0, 0, up.w, up.h, s.bodyCorners)} fill={`url(#${metal})`} />
          <path className="df-glass" d={box(rim, rim, up.w - rim * 2, up.h - rim * 2, inner)} />
          {turn && s.kind === 'duo-folded' && (
            // The spine: the other half, folded behind.
            <rect
              className="df-spine"
              x={rim}
              y={rim}
              width={s.body.l * 0.4}
              height={up.h - rim * 2}
            />
          )}
          {s.kind === 'duo-open' && (
            // The hinge, where the fold meets the edges.
            <>
              <rect className="df-spine" x={0} y={up.h / 2 - 12} width={rim} height={24} />
              <rect className="df-spine" x={up.w - rim} y={up.h / 2 - 12} width={rim} height={24} />
            </>
          )}
          {turn && s.home && (
            <circle
              className="df-home"
              cx={cx}
              cy={up.h - s.body.b / 2}
              r={s.home}
              strokeWidth={small ? 8 : 3}
            />
          )}
        </g>
      </svg>
      <span
        className={live ? 'df-screen is-live' : 'df-screen'}
        style={{
          left: share(scr.x, out.w),
          top: share(scr.y, out.h),
          width: share(scr.w, out.w),
          height: share(scr.h, out.h),
          ...(live
            ? {}
            : { borderRadius: cornersCss(turn ? s : { ...s, corners: all4(s.corners) }, held) })
        }}
      >
        {children}
      </span>
      {cut && (
        <svg className="df-cut" {...view}>
          <g transform={place}>
            <path
              d={box(
                s.body.l + cut.x,
                // The notch hangs from the body: overlap it, or a hairline of screen shows between.
                s.body.t + cut.y - (cut.y ? 0 : 2),
                cut.w,
                cut.h + (cut.y ? 0 : 2),
                cut.y ? all(cut.h / 2) : [0, 0, cut.h * 0.62, cut.h * 0.62]
              )}
            />
          </g>
        </svg>
      )}
    </span>
  )
}

const all = (r: number): Corners => [r, r, r, r]
/** Not known which side is the square one: cut none of the screen away. */
const all4 = (c: Corners): Corners => all(Math.min(...c))
