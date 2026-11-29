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
      <rect x="2.5" y="3" width="11" height="10" rx="2" />
      <path d="M2.5 6.5h11M5 4.8h.01" />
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
      <path d="M6 2.5h4M6.5 2.5v4L3.2 12.2a1.2 1.2 0 0 0 1 1.8h7.6a1.2 1.2 0 0 0 1-1.8L9.5 6.5v-4" />
      <path d="M5 10h6" />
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

/** A small rounded tile that says what an agent is about. */
export function AgentIcon({
  topic,
  size = 18
}: {
  topic: AgentTopic
  size?: number
}): React.JSX.Element {
  return (
    <span className={`cr-icon ${topic}`} style={{ width: size, height: size }} aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        width={size >= 28 ? 17 : size - 6}
        height={size >= 28 ? 17 : size - 6}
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
