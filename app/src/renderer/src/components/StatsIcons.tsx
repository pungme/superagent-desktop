import { useEffect, useState, type CSSProperties } from 'react'
import { useStore } from '../state'
import { useProjectIcon } from '../hooks/useProjectIcon'
import { KindIcon, ProjectTile } from './ProjectIcon'
import { knownAccent, readAccent, type Accent } from '../lib/icon-accent'
import type { Workspace } from '../../../preload'

/**
 * Settings › Statistics' small pictures: a glyph per section header and per figure (one stroke
 * weight, SF Symbols-like, drawn in currentColor), and each project's own tile on its row.
 */
export type StatGlyph =
  | 'tokens'
  | 'finished'
  | 'needed'
  | 'clock'
  | 'hourglass'
  | 'timer'
  | 'bolt'
  | 'bubble'
  | 'flag'
  | 'loop'
  | 'gauge'
  | 'chart'
  | 'calendar'
  | 'pulse'
  | 'infinity'
  | 'agent'

export function StatIcon({ name, size = 12 }: { name: StatGlyph; size?: number }): React.JSX.Element {
  const p = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }
  switch (name) {
    case 'tokens':
      return (
        <svg {...p}>
          <path d="M7 1.8 8.3 5.7 12.2 7 8.3 8.3 7 12.2 5.7 8.3 1.8 7 5.7 5.7z" />
          <path d="M12.6 10.6 13.2 12.1 14.6 12.6 13.2 13.2 12.6 14.6 12.1 13.2 10.6 12.6 12.1 12.1z" />
        </svg>
      )
    case 'finished':
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="6.2" />
          <path d="M5.2 8.2 7.1 10 10.9 6.1" />
        </svg>
      )
    case 'needed':
      return (
        <svg {...p}>
          <path d="M4 11.2V7.4a4 4 0 0 1 8 0v3.8l1.2 1.3H2.8z" />
          <path d="M6.6 14.1a1.5 1.5 0 0 0 2.8 0" />
        </svg>
      )
    case 'clock':
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 4.6V8l2.3 1.5" />
        </svg>
      )
    case 'hourglass':
      return (
        <svg {...p}>
          <path d="M4 1.8h8M4 14.2h8" />
          <path d="M5 1.8c0 3 3 4 3 6.2s-3 3.2-3 6.2M11 1.8c0 3-3 4-3 6.2s3 3.2 3 6.2" />
        </svg>
      )
    case 'timer':
      return (
        <svg {...p}>
          <circle cx="8" cy="9.2" r="5.2" />
          <path d="M6.4 1.8h3.2M8 6.4v2.8M12.2 4.4l1-1" />
        </svg>
      )
    case 'bolt':
      return (
        <svg {...p}>
          <path d="M9 1.8 3.6 9h4l-1 5.2L12.4 7h-4z" />
        </svg>
      )
    case 'bubble':
      return (
        <svg {...p}>
          <path d="M2.4 7.2c0-2.8 2.5-4.6 5.6-4.6s5.6 1.8 5.6 4.6-2.5 4.6-5.6 4.6c-.7 0-1.4-.1-2-.3L3 13l.6-2.6c-.8-.8-1.2-1.9-1.2-3.2z" />
        </svg>
      )
    case 'flag':
      return (
        <svg {...p}>
          <path d="M3.4 14.4V2.2M3.4 2.8h8.8l-1.8 3 1.8 3H3.4" />
        </svg>
      )
    case 'loop':
      return (
        <svg {...p}>
          <path d="M12.8 6.2A5 5 0 0 0 3.6 5M3.2 9.8a5 5 0 0 0 9.2 1.2" />
          <path d="M3.4 2.4V5h2.6M12.6 13.6V11H10" />
        </svg>
      )
    case 'gauge':
      return (
        <svg {...p}>
          <path d="M2.2 11.4a6 6 0 1 1 11.6 0" />
          <path d="M8 10 10.6 6" />
          <circle cx="8" cy="10.4" r="0.6" fill="currentColor" />
        </svg>
      )
    case 'chart':
      return (
        <svg {...p}>
          <path d="M2.4 13.6h11.2" />
          <path d="M4.4 11V8.2M8 11V4.4M11.6 11V6.6" />
        </svg>
      )
    case 'calendar':
      return (
        <svg {...p}>
          <rect x="2.2" y="3" width="11.6" height="10.8" rx="1.8" />
          <path d="M2.2 6.6h11.6M5.4 1.6v2.6M10.6 1.6v2.6" />
        </svg>
      )
    case 'pulse':
      return (
        <svg {...p}>
          <path d="M1.6 8.4h2.8l1.6-4 2.6 8 1.8-4.6h3.9" />
        </svg>
      )
    case 'infinity':
      return (
        <svg {...p}>
          <path d="M8 8c-1.4-1.8-2.4-2.8-3.8-2.8a2.8 2.8 0 0 0 0 5.6C5.6 10.8 6.6 9.8 8 8zm0 0c1.4 1.8 2.4 2.8 3.8 2.8a2.8 2.8 0 0 0 0-5.6C10.4 5.2 9.4 6.2 8 8z" />
        </svg>
      )
    case 'agent':
      return (
        <svg {...p}>
          <rect x="3" y="4.6" width="10" height="8.2" rx="2.2" />
          <path d="M8 2v2.6M6 8.4v.4M10 8.4v.4" />
        </svg>
      )
  }
}

/** A section header's words with its glyph in front (the label stays the app's small capitals). */
export function StatHead({ icon, children }: { icon: StatGlyph; children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="stats-head">
      <span className="stats-head-icon">
        <StatIcon name={icon} size={12} />
      </span>
      <span>{children}</span>
    </span>
  )
}

/** The workspace a statistics row is about: by id when main sent one, else by its name. */
function useWorkspace(id: string | undefined, name: string): Workspace | undefined {
  return useStore((s) => {
    let byName: Workspace | undefined
    for (const g of s.tree)
      for (const w of g.workspaces) {
        if (id && w.id === id) return w
        if (!byName && w.name === name) byName = w
      }
    return id ? undefined : byName
  })
}

function useAccent(src: string): Accent | null {
  const [accent, setAccent] = useState<Accent | null>(() => (src ? (knownAccent(src) ?? null) : null))
  useEffect(() => {
    if (!src) {
      setAccent(null)
      return
    }
    const k = knownAccent(src)
    if (k !== undefined) {
      setAccent(k)
      return
    }
    let alive = true
    void readAccent(src).then((a) => alive && setAccent(a))
    return () => {
      alive = false
    }
  }, [src])
  return accent
}

/** A row's project: the tile the sidebar draws and the bar colour its icon gives. */
export function useStatProject(
  id: string | undefined,
  name: string
): { tile: React.JSX.Element; barStyle: CSSProperties | undefined } {
  const ws = useWorkspace(id, name)
  const icon = useProjectIcon(ws?.id ?? '', ws?.path ?? '', ws?.kind ?? 'none')
  const favicon = ws?.kind === 'browser' ? localStorage.getItem(`favicon:${ws.id}`) : null
  const src = favicon || (icon && icon.source !== 'kind' ? icon.dataUri : '')
  const accent = useAccent(src)
  const tile = !ws ? (
    <span className="project-tile glyph kind stats-ptile" data-fit="kind">
      <KindIcon kind="folder" size={11} />
    </span>
  ) : ws.kind === 'browser' ? (
    favicon ? (
      <span className="project-tile glyph stats-ptile" data-fit="glyph">
        <img src={favicon} alt="" />
      </span>
    ) : (
      <span className="project-tile glyph kind stats-ptile" data-fit="kind">
        <KindIcon kind="browser" size={11} />
      </span>
    )
  ) : (
    <ProjectTile icon={icon} kind={ws.kind} className="stats-ptile" />
  )
  const barStyle = accent
    ? ({ '--bar-h': String(accent.h), '--bar-s': `${accent.s}%` } as CSSProperties)
    : undefined
  return { tile, barStyle }
}
