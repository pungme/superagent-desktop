import { useContext } from 'react'
import { AbsentSetting } from '../lib/setting-landing'
import {
  settingDef,
  settingMark,
  type SettingIconName,
  type SettingId
} from '../lib/settings-index'
import './setting-row.css'

/**
 * A setting's row and its icon. The icons are one family with the page list's (NavIcon in
 * Settings.tsx): lines in the text colour on a 20x20 grid, 1.5 wide, drawn at 16px.
 */
const dot = (x: number, y: number): string => `M${x} ${y}h.01`
const RING = <circle cx="10" cy="10" r="6.8" />
const ICONS: Record<SettingIconName, React.JSX.Element> = {
  accessibility: (
    <>
      <circle cx="10" cy="4.2" r="1.6" />
      <path d="M4 7.8c4 1.2 8 1.2 12 0M10 8.7v3.6M10 12.3 7.4 17M10 12.3l2.6 4.7" />
    </>
  ),
  agents: (
    <>
      <path d="M9 3.2l1.7 4.3L15 9.2l-4.3 1.7L9 15.2l-1.7-4.3L3 9.2l4.3-1.7z" />
      <path d="M15.4 13.2l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7z" />
    </>
  ),
  'app-icon': (
    <>
      <rect x="3" y="3" width="14" height="14" rx="4" />
      <rect x="7.5" y="7.5" width="5" height="5" rx="1.2" />
    </>
  ),
  archive: (
    <>
      <rect x="3" y="4" width="14" height="3.6" rx="1" />
      <path d="M4.4 7.6v7.2A1.2 1.2 0 0 0 5.6 16h8.8a1.2 1.2 0 0 0 1.2-1.2V7.6M8.2 10.6h3.6" />
    </>
  ),
  ban: (
    <>
      {RING}
      <path d="M5.2 5.2l9.6 9.6" />
    </>
  ),
  bars: <path d="M3.5 16.5h13M5.8 13.5v-3M10 13.5v-8M14.2 13.5V8.5" />,
  battery: (
    <>
      <rect x="2.5" y="6" width="13" height="8" rx="2" />
      <path d="M17.8 9v2M5.3 8.8v2.4" />
    </>
  ),
  bell: (
    <path d="M5.4 8.6a4.6 4.6 0 0 1 9.2 0c0 3.8 1.6 5 1.6 5H3.8s1.6-1.2 1.6-5M8.4 16.2a1.8 1.8 0 0 0 3.2 0" />
  ),
  book: (
    <>
      <path d="M5.8 3h9.7v14H5.8a1.8 1.8 0 0 1-1.8-1.8V4.8A1.8 1.8 0 0 1 5.8 3Z" />
      <path d="M4 15.2a1.8 1.8 0 0 1 1.8-1.8h9.7M8 6.6h4.5" />
    </>
  ),
  bubble: (
    <path d="M5 4h10a2 2 0 0 1 2 2v5.4a2 2 0 0 1-2 2H9.6L6 16.6v-3.2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
  ),
  check: (
    <>
      {RING}
      <path d="M7 10.2l2.1 2.1L13.2 8" />
    </>
  ),
  clock: (
    <>
      {RING}
      <path d="M10 6.2V10l2.6 1.7" />
    </>
  ),
  cloud: <path d="M5.6 15h8.1a3.1 3.1 0 0 0 .5-6.2A4.6 4.6 0 0 0 5.6 8.2 3.4 3.4 0 0 0 5.6 15Z" />,
  code: <path d="M6.8 6 3 10l3.8 4M13.2 6 17 10l-3.8 4M11.3 4.6 8.7 15.4" />,
  conductor: (
    <>
      <circle cx="10" cy="4.5" r="2" />
      <circle cx="4.5" cy="15" r="2" />
      <circle cx="15.5" cy="15" r="2" />
      <path d="M10 6.5V10M10 10l-4.4 3.3M10 10l4.4 3.3" />
    </>
  ),
  contrast: (
    <>
      {RING}
      <path d="M10 3.2a6.8 6.8 0 0 1 0 13.6z" fill="currentColor" fillOpacity="0.4" />
    </>
  ),
  cursor: <path d="M4.5 3.8 16 9l-4.9 1.7L9.2 15.6z" />,
  database: (
    <>
      <ellipse cx="10" cy="5.4" rx="6" ry="2.4" />
      <path d="M4 5.4v9.2C4 15.9 6.7 17 10 17s6-1.1 6-2.4V5.4M4 10c0 1.3 2.7 2.4 6 2.4s6-1.1 6-2.4" />
    </>
  ),
  drop: <path d="M10 3s4.9 5 4.9 8.9a4.9 4.9 0 0 1-9.8 0C5.1 8 10 3 10 3Z" />,
  eye: (
    <>
      <path d="M2.5 10S5.2 5.2 10 5.2 17.5 10 17.5 10 14.8 14.8 10 14.8 2.5 10 2.5 10Z" />
      <circle cx="10" cy="10" r="2.1" />
    </>
  ),
  'eye-off': (
    <path d="M8 5.5a7 7 0 0 1 2-.3c4.8 0 7.5 4.8 7.5 4.8a13 13 0 0 1-2 2.5M12.6 14.3a7 7 0 0 1-2.6.5C5.2 14.8 2.5 10 2.5 10a13 13 0 0 1 3-3.3M8.5 8.5a2.1 2.1 0 0 0 3 3M4 4l12 12" />
  ),
  file: (
    <>
      <path d="M6 3h5.5L15.5 7v8.5A1.5 1.5 0 0 1 14 17H6a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 6 3Z" />
      <path d="M11.3 3.2V7.2h4M7.5 10.5h5M7.5 13.5h3" />
    </>
  ),
  flask: (
    <path d="M7.5 3h5M8.5 3v5L4.6 14.8A1.5 1.5 0 0 0 5.9 17h8.2a1.5 1.5 0 0 0 1.3-2.2L11.5 8V3M6.5 12.5h7" />
  ),
  folder: (
    <path d="M3 6a1.5 1.5 0 0 1 1.5-1.5h3.3L9.5 6.5h6A1.5 1.5 0 0 1 17 8v6.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z" />
  ),
  forward: (
    <>
      <rect x="7" y="7" width="10" height="9.5" rx="1.8" />
      <path d="M4.5 12.8A1.5 1.5 0 0 1 3 11.3V5a1.5 1.5 0 0 1 1.5-1.5h7.3A1.5 1.5 0 0 1 13.3 5" />
    </>
  ),
  gauge: <path d="M4.6 15a7 7 0 1 1 10.8 0M10 11l3-3.6" />,
  globe: (
    <>
      {RING}
      <path d="M3.2 10h13.6M10 3.2c1.9 1.9 2.8 4.2 2.8 6.8s-.9 4.9-2.8 6.8c-1.9-1.9-2.8-4.2-2.8-6.8s.9-4.9 2.8-6.8Z" />
    </>
  ),
  grid: (
    <>
      <rect x="3.5" y="3.5" width="5.2" height="5.2" rx="1.3" />
      <rect x="11.3" y="3.5" width="5.2" height="5.2" rx="1.3" />
      <rect x="3.5" y="11.3" width="5.2" height="5.2" rx="1.3" />
      <rect x="11.3" y="11.3" width="5.2" height="5.2" rx="1.3" />
    </>
  ),
  help: (
    <>
      {RING}
      <path d={`M8 8a2 2 0 1 1 2.9 1.8c-.6.3-.9.7-.9 1.4M10 13.6h.01`} />
    </>
  ),
  history: <path d="M4 10.3a6.2 6.2 0 1 0 1.9-4.7L4 7.3M4 3.8v3.5h3.5M10.2 7v3.4l2.3 1.4" />,
  hourglass: (
    <path d="M5 3h10M5 17h10M6 3v2.5c0 2.3 4 3.2 4 4.5s-4 2.2-4 4.5V17M14 3v2.5c0 2.3-4 3.2-4 4.5s4 2.2 4 4.5V17" />
  ),
  info: (
    <>
      {RING}
      <path d="M10 9.3v4M10 6.7h.01" />
    </>
  ),
  key: (
    <>
      <circle cx="6.8" cy="10" r="3.3" />
      <path d="M10.1 10H17v2.6M14 10v2" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.5" y="5" width="15" height="10" rx="2" />
      <path d={`${dot(6, 8.5)}${dot(10, 8.5)}${dot(14, 8.5)}M6.5 11.8h7`} />
    </>
  ),
  keycap: (
    <>
      <rect x="3.5" y="3.5" width="13" height="13" rx="3" />
      <path d="M7.4 13l2.6-6 2.6 6M8.3 11h3.4" />
    </>
  ),
  laptop: (
    <>
      <rect x="4.3" y="4.5" width="11.4" height="8" rx="1.4" />
      <path d="M2.5 15.5h15" />
    </>
  ),
  layers: <path d="M10 3.5 17 7l-7 3.5L3 7zM3.5 10.3 10 13.5l6.5-3.2M3.5 13.5l6.5 3.2 6.5-3.2" />,
  mail: (
    <>
      <rect x="2.8" y="4.5" width="14.4" height="11" rx="1.8" />
      <path d="M3.3 5.8 10 11l6.7-5.2" />
    </>
  ),
  menubar: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2" />
      <path d={`M3 8h14${dot(14.2, 6)}${dot(11.8, 6)}`} />
    </>
  ),
  mic: (
    <>
      <rect x="7.8" y="3" width="4.4" height="8.2" rx="2.2" />
      <path d="M5.2 9.5a4.8 4.8 0 0 0 9.6 0M10 14.3V17" />
    </>
  ),
  moon: <path d="M16 11.9A6.6 6.6 0 0 1 8.1 4a6.6 6.6 0 1 0 7.9 7.9Z" />,
  mouse: (
    <>
      <rect x="5.8" y="3" width="8.4" height="14" rx="4.2" />
      <path d="M10 6v2.5" />
    </>
  ),
  open: (
    <path d="M8.3 4.5H5.5A1.5 1.5 0 0 0 4 6v8.5A1.5 1.5 0 0 0 5.5 16H14a1.5 1.5 0 0 0 1.5-1.5v-2.8M11.7 3.8h4.5v4.5M16 4 9.5 10.5" />
  ),
  order: (
    <path d="M6.5 16V4M6.5 4 3.8 6.7M6.5 4l2.7 2.7M13.5 4v12M13.5 16l-2.7-2.7M13.5 16l2.7-2.7" />
  ),
  pause: (
    <>
      {RING}
      <path d="M8.3 7.6v4.8M11.7 7.6v4.8" />
    </>
  ),
  pen: (
    <path d="M4 16l.8-3.3 8.4-8.4a1.5 1.5 0 0 1 2.1 0l.4.4a1.5 1.5 0 0 1 0 2.1l-8.4 8.4zM11.7 5.8l2.5 2.5" />
  ),
  phone: (
    <>
      <rect x="5.8" y="2.8" width="8.4" height="14.4" rx="2" />
      <path d="M9 14.7h2" />
    </>
  ),
  pip: (
    <>
      <rect x="2.8" y="4" width="14.4" height="12" rx="2" />
      <rect x="10" y="10" width="4.7" height="3.5" rx=".8" />
    </>
  ),
  plus: (
    <>
      {RING}
      <path d="M10 7v6M7 10h6" />
    </>
  ),
  pulse: <path d="M2.8 10.5h3.2l2-5.5 3.7 10 2-4.5h3.5" />,
  refresh: (
    <path d="M15.9 9A6 6 0 0 0 5.3 6.3L4 7.7M4 4.2v3.5h3.5M4.1 11a6 6 0 0 0 10.6 2.7l1.3-1.4M16 15.8v-3.5h-3.5" />
  ),
  repeat: (
    <path d="M13.5 3.5 16 6l-2.5 2.5M4 9.5V8a2 2 0 0 1 2-2h10M6.5 16.5 4 14l2.5-2.5M16 10.5V12a2 2 0 0 1-2 2H4" />
  ),
  screen: (
    <>
      <rect x="2.8" y="4" width="14.4" height="9.5" rx="1.6" />
      <path d="M7.3 16.5h5.4M10 13.5v3" />
    </>
  ),
  send: <path d="M16.8 3.2 8.9 11.1M16.8 3.2 11.9 16.8 8.9 11.1 3.2 8.1z" />,
  server: (
    <>
      <rect x="3" y="4" width="14" height="5" rx="1.5" />
      <rect x="3" y="11" width="14" height="5" rx="1.5" />
      <path d={`${dot(6, 6.5)}${dot(6, 13.5)}`} />
    </>
  ),
  shield: <path d="M10 2.8 4.3 5v4.6c0 3.6 2.4 6.3 5.7 7.6 3.3-1.3 5.7-4 5.7-7.6V5z" />,
  'shield-check': (
    <>
      <path d="M10 2.8 4.3 5v4.6c0 3.6 2.4 6.3 5.7 7.6 3.3-1.3 5.7-4 5.7-7.6V5z" />
      <path d="M7.5 9.9l1.8 1.8 3.2-3.3" />
    </>
  ),
  sidebar: (
    <>
      <rect x="2.8" y="4" width="14.4" height="12" rx="2" />
      <path d="M7.8 4v12" />
    </>
  ),
  signal: (
    <>
      <circle cx="10" cy="10" r="1.5" />
      <path d="M6.9 13.1a4.4 4.4 0 0 1 0-6.2M13.1 6.9a4.4 4.4 0 0 1 0 6.2M4.6 15.4a7.6 7.6 0 0 1 0-10.8M15.4 4.6a7.6 7.6 0 0 1 0 10.8" />
    </>
  ),
  speaker: (
    <path d="M3.5 8v4H6l3.8 3V5L6 8zM12.6 7.7a3.3 3.3 0 0 1 0 4.6M14.8 5.6a6.3 6.3 0 0 1 0 8.8" />
  ),
  star: <path d="M10 2.9l2.2 4.6 5 .6-3.7 3.4 1 5L10 14l-4.5 2.5 1-5L2.8 8.1l5-.6z" />,
  steps: (
    <path d="M9.5 5.5H17M9.5 10H17M9.5 14.5H17M3.2 5.6l1.2 1.2 2-2.3M3.2 14.6l1.2 1.2 2-2.3M4.7 10h.01" />
  ),
  sun: (
    <>
      <circle cx="10" cy="10" r="3.2" />
      <path d="M10 2.8v1.4M10 15.8v1.4M2.8 10h1.4M15.8 10h1.4M4.9 4.9l1 1M14.1 14.1l1 1M4.9 15.1l1-1M14.1 5.9l1-1" />
    </>
  ),
  target: (
    <>
      <circle cx="10" cy="10" r="5.5" />
      <path d="M10 2.5v3.5M10 14v3.5M2.5 10H6M14 10h3.5" />
    </>
  ),
  terminal: (
    <>
      <rect x="2.8" y="4" width="14.4" height="12" rx="2" />
      <path d="M6 8l2.3 2L6 12M10.5 12.3h3.3" />
    </>
  ),
  trash: (
    <path d="M4 6h12M8 6V4.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V6M5.4 6l.7 9.6A1.5 1.5 0 0 0 7.6 17h4.8a1.5 1.5 0 0 0 1.5-1.4L14.6 6M8.5 9v4.7M11.5 9v4.7" />
  ),
  undo: <path d="M4 10a6 6 0 1 0 2-4.5L4 7.4M4 3.9v3.5h3.5" />,
  wand: (
    <path d="M3.5 16.5 11.5 8.5M10 7l3 3M14.5 2.8v3M13 4.3h3M16 10.5v2.4M14.8 11.7h2.4M7 3.5v2M6 4.5h2" />
  ),
  wifi: (
    <path d="M2.8 8a10.3 10.3 0 0 1 14.4 0M5.3 10.8a6.7 6.7 0 0 1 9.4 0M7.8 13.5a3.1 3.1 0 0 1 4.4 0M10 16h.01" />
  ),
  'window-off': (
    <>
      <rect x="2.8" y="4" width="14.4" height="12" rx="2" />
      <path d="M8 8l4 4M12 8l-4 4" />
    </>
  )
}

export function SettingIcon({ name }: { name: SettingIconName }): React.JSX.Element {
  return (
    <svg
      className="setting-icon"
      viewBox="0 0 20 20"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {ICONS[name]}
    </svg>
  )
}

export function AbsentNote({ at }: { at: SettingId | null }): React.JSX.Element | null {
  const a = useContext(AbsentSetting)
  if (!a || a.at !== at) return null
  return (
    <span className="setting-absent" role="status">
      {a.text}
    </span>
  )
}

/**
 * One setting. Its title, line and icon come from lib/settings-index.ts by its id; `desc` replaces the
 * line where it changes with the setting's state. A row that is data and not a setting of its own
 * (one per project) gives its own title and icon.
 */
export function Row({
  id,
  icon,
  title,
  desc,
  stacked,
  children
}: (
  | { id: SettingId; icon?: undefined; title?: string; desc?: string }
  | { id?: undefined; icon: SettingIconName; title: string; desc: string }
) & {
  /** The control goes under the words, at full width: for one too big to sit beside them. */
  stacked?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const d = id && settingDef(id)
  return (
    <div className={`settings-row${stacked ? ' stacked' : ''}`} {...(id ? settingMark(id) : null)}>
      <div className="settings-label">
        <SettingIcon name={d ? d.icon : icon!} />
        <strong>{title ?? (d && d.title)}</strong>
        <span>{desc ?? (d && d.desc)}</span>
        {id && <AbsentNote at={id} />}
      </div>
      {children}
    </div>
  )
}
