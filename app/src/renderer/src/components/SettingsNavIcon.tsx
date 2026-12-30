import type { SettingsSection } from '../lib/settings-index'

/**
 * The section list's icons: one family, drawn as lines in the text colour. They
 * were a mix of emoji and symbol characters, which came out in three sizes and
 * two styles, and the emoji ignored the theme.
 */
const NAV_ICONS: Record<SettingsSection, React.JSX.Element> = {
  cloud: (
    <>
      <path d="M5.5 14.5h8.2a3 3 0 0 0 .5-5.96A4.5 4.5 0 0 0 5.6 7.9 3.3 3.3 0 0 0 5.5 14.5Z" />
    </>
  ),
  keyboard: (
    <>
      <rect x="2.5" y="5" width="15" height="10" rx="2" />
      <path d="M6 8.5h.01M10 8.5h.01M14 8.5h.01M6.5 11.8h7" />
    </>
  ),
  general: (
    <>
      <path d="M3 5h6M13 5h4M3 10h2M9 10h8M3 15h8M15 15h2" />
      <circle cx="11" cy="5" r="2" />
      <circle cx="7" cy="10" r="2" />
      <circle cx="13" cy="15" r="2" />
    </>
  ),
  connections: (
    <>
      <path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5L10 5" />
      <path d="M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1-1" />
    </>
  ),
  agents: (
    <>
      <path d="M10 2.5l1.7 4.3 4.3 1.7-4.3 1.7L10 14.5l-1.7-4.3L4 8.5l4.3-1.7z" />
      <path d="M15.5 13.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />
    </>
  ),
  skills: <path d="M10 2.7l2.2 4.8 5.1.5-3.9 3.5 1.2 5L10 13.9l-4.6 2.6 1.2-5-3.9-3.5 5.1-.5z" />,
  logins: (
    <>
      <circle cx="7" cy="10" r="3.5" />
      <path d="M10.5 10h7M15 10v2.5M17.5 10v2" />
    </>
  ),
  phone: (
    <>
      <rect x="6" y="2.5" width="8" height="15" rx="2" />
      <path d="M9 15h2" />
    </>
  ),
  conductor: (
    <>
      <circle cx="10" cy="4.5" r="2" />
      <circle cx="4.5" cy="15" r="2" />
      <circle cx="15.5" cy="15" r="2" />
      <path d="M10 6.5v3.5M10 10 5.6 13.3M10 10l4.4 3.3" />
    </>
  ),
  advanced: (
    <>
      <path d="M12.5 3.5a4 4 0 0 0-4.6 5.3L3 13.7 6.3 17l4.9-4.9a4 4 0 0 0 5.3-4.6l-2.6 2.6-2.4-.6-.6-2.4z" />
    </>
  ),
  statistics: (
    <>
      <path d="M3.5 16.5h13" />
      <path d="M5.5 13.5v-3M9 13.5v-8M12.5 13.5V9M16 13.5V6.5" />
    </>
  ),
  about: (
    <>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 9v5M10 6.2v.1" />
    </>
  )
}

export function NavIcon({ id }: { id: SettingsSection }): React.JSX.Element {
  return (
    <svg
      className="settings-nav-icon"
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
      {NAV_ICONS[id]}
    </svg>
  )
}
