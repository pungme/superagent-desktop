// Our agents' own icons: whole tiles, with their corners, light and edge. To change one, replace its file; to add one, name it after the app.
import { CATALOG } from '../../../shared/app-catalog'
import type { AppColor, AppIcon } from '../../../shared/user-apps'

const FILES = import.meta.glob<string>('../assets/app-icons/*.svg', { eager: true, import: 'default', query: '?url' })
const iconOf = (id: string): string | undefined => FILES[`../assets/app-icons/${id}.svg`]

/** One of ours as the page offers it (`id`), or as the person has it (`origin`, `catalogId`). */
export type Tile = { icon: AppIcon; color: AppColor; id?: string; origin?: string; catalogId?: string | null }

/** Its own icon, for one of ours whose icon and colour nobody changed; everything else keeps the plain tile. */
export function ownIcon(app: Tile): string | undefined {
  const c = CATALOG.find((x) => x.id === (app.origin ? app.origin === 'ours' && app.catalogId : app.id))
  return c && c.icon === app.icon && c.color === app.color ? iconOf(c.id) : undefined
}
