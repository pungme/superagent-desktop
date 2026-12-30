import { APP_COLORS, type AppIcon } from '../../../shared/user-apps'
import { ownIcon, type Tile } from './app-icons'

/** Every icon on one 24 grid, one weight. */
const PATHS: Record<AppIcon, string> = {
  chart: 'M6 19v-7M12 19V5M18 19v-10',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  plane: 'M20 4L4 10.5l6.5 3L13.5 20zM20 4l-9.5 9.5',
  list: 'M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01',
  calendar: 'M5 6.5h14v13H5zM5 11h14M9 4v4M15 4v4',
  clock: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4.5l3 1.8',
  book: 'M12 7c-2-1.7-4.5-2-8-2v13c3.5 0 6 .3 8 2 2-1.7 4.5-2 8-2V5c-3.5 0-6 .3-8 2zM12 7v13',
  heart: 'M12 19.5C6 15.5 4 12.5 4 9.3A4.2 4.2 0 0 1 12 7.5a4.2 4.2 0 0 1 8 1.8c0 3.2-2 6.2-8 10.2z',
  home: 'M4 11.5L12 5l8 6.5M6.5 10v9h11v-9',
  cart: 'M3 5h2.5l2 10h10l2-7H6.5M9 19.5h.01M16.5 19.5h.01',
  music: 'M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  star: 'M12 4l2.5 5.2 5.7.8-4.1 4 1 5.7L12 17l-5.1 2.7 1-5.7-4.1-4 5.7-.8z',
  note: 'M6 4h9l4 4v12H6zM9.5 12h6M9.5 15.5h4',
  food: 'M7 4v6a2.5 2.5 0 0 0 5 0V4M9.5 12.5V20M17 4c-1.8 1.5-2.5 4-2.5 7H17zM17 11v9',
  run: 'M4 13h3.5l2.5-7 4 12 2.5-5H20',
  gift: 'M5 11h14v9H5zM4 7.5h16V11H4zM12 7.5V20M12 7.5C9 7.5 7.5 6.5 8 5s3-1 4 2.5c1-3.5 3.5-4 4-2.5s-1 2.5-4 2.5z',
  camera: 'M4 8h4l1.5-2.5h5L16 8h4v11H4zM12 16.5a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z',
  money: 'M17 6.5A7 7 0 1 0 17 17.5M4 10.5h9M4 13.8h8',
  leaf: 'M5 19C5 10 10 5 19.5 5 19.5 14 15 19 8 18M5 19c2-4 5-7 9-9',
  app: 'M5 5h5.5v5.5H5zM13.5 5H19v5.5h-5.5zM5 13.5h5.5V19H5zM13.5 13.5H19V19h-5.5z'
}

/** An app's small coloured tile: the sidebar, its bar, ⌘K. */
export function AppTile({
  app,
  size
}: {
  app: Tile
  size?: number
}): React.JSX.Element {
  const own = ownIcon(app)
  if (own) return <img className="uapp-icon" src={own} width={size ?? 22} height={size ?? 22} alt="" draggable={false} />
  const box = size ? { width: size, height: size, borderRadius: size * 0.27 } : null
  return (
    <span
      className="uapp-tile"
      style={{ background: APP_COLORS[app.color], ...box }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" style={size ? { width: size * 0.64, height: size * 0.64 } : undefined}>
        <path d={PATHS[app.icon]} />
      </svg>
    </span>
  )
}
