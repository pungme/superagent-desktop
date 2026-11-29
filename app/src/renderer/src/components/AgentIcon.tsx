import type { AgentTopic } from '../../../shared/conductor'

/** Stroke paths on the app's usual 16px grid (the toolbar's icons are drawn the same way). */
const PATHS: Record<AgentTopic, React.JSX.Element> = {
  bug: (
    <>
      <path d="M5.5 5.5a2.5 2.5 0 0 1 5 0v4a2.5 2.5 0 0 1-5 0z" />
      <path d="M3 8h2.5M10.5 8H13M3.5 4.5l2 1.5M12.5 4.5l-2 1.5M3.5 12l2-1.5M12.5 12l-2-1.5" />
    </>
  ),
  design: (
    <>
      <path d="M8 2.5a5.5 5.5 0 1 0 0 11c.9 0 1.4-.6 1.4-1.3 0-.9-.8-1.2-.8-2 0-.7.6-1.2 1.4-1.2h1.4a2.1 2.1 0 0 0 2.1-2.1C13.5 4.5 11 2.5 8 2.5z" />
      <path d="M5.2 8h.01M6.6 5.3h.01M9.6 5.1h.01" />
    </>
  ),
  backend: (
    <>
      <ellipse cx="8" cy="4" rx="4.5" ry="1.8" />
      <path d="M3.5 4v8c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8V4M3.5 8c0 1 2 1.8 4.5 1.8S12.5 9 12.5 8" />
    </>
  ),
  test: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M5.6 8.2l1.7 1.7 3.2-3.4" />
    </>
  ),
  release: (
    <>
      <path d="M8 13.5V6M5 8.5L8 5.5l3 3" />
      <path d="M3.5 3h9" />
    </>
  ),
  research: (
    <>
      <circle cx="7" cy="7" r="4" />
      <path d="M10 10l3.5 3.5" />
    </>
  ),
  docs: (
    <>
      <path d="M4 2.5h5.5L12.5 5.5v8H4z" />
      <path d="M9.5 2.5v3h3M6 8.5h4.5M6 10.8h4.5" />
    </>
  ),
  performance: (
    <>
      <path d="M2.9 11.6a5.5 5.5 0 1 1 10.2 0" />
      <path d="M8 9.6l2.4-3.1M8 9.6h.01" />
    </>
  ),
  phone: (
    <>
      <rect x="4.5" y="1.8" width="7" height="12.4" rx="1.8" />
      <path d="M7 12h2" />
    </>
  ),
  feature: <path d="M8 2.2l1.5 3.9 3.9 1.5-3.9 1.5L8 13l-1.5-3.9-3.9-1.5 3.9-1.5z" />,
  chat: (
    <path d="M3 4.5a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11a1.5 1.5 0 0 1-1-1.4z" />
  ),
  default: (
    <>
      <circle cx="8" cy="8" r="2" />
      <path d="M8 2.5v1.5M8 12v1.5M2.5 8H4M12 8h1.5" />
    </>
  )
}

/** Said on hover, so a tile is never a riddle. */
const NAMES: Record<AgentTopic, string> = {
  bug: 'Bug fix',
  design: 'Design',
  release: 'Release',
  test: 'Test / review',
  research: 'Research',
  docs: 'Docs',
  performance: 'Performance',
  phone: 'iPhone',
  backend: 'Backend',
  feature: 'Feature',
  chat: 'Question',
  default: 'Agent'
}

/** A small rounded tile that says what an agent is about, tinted per kind. */
export function AgentIcon({
  topic,
  size = 18,
  glyph,
  named = true
}: {
  topic: AgentTopic
  size?: number
  /** The drawing's size, when it should not follow the tile's. */
  glyph?: number
  /** Its kind as a native tooltip; off where the thing around it has a tooltip of its own. */
  named?: boolean
}): React.JSX.Element {
  const g = glyph ?? (size >= 28 ? 17 : size - 6)
  return (
    <span
      className={`cr-icon ${topic}`}
      style={{ width: size, height: size }}
      title={named ? NAMES[topic] : undefined}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 16 16"
        width={g}
        height={g}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {PATHS[topic]}
      </svg>
    </span>
  )
}
