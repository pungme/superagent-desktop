// The six agents' own icons: whole tiles, with their corners, light and edge. To change one, replace its file.
import bills from '../assets/app-icons/bills.svg'
import followUps from '../assets/app-icons/follow-ups.svg'
import meetings from '../assets/app-icons/meetings.svg'
import releaseNotes from '../assets/app-icons/release-notes.svg'
import research from '../assets/app-icons/research.svg'
import weeklyReport from '../assets/app-icons/weekly-report.svg'
import { CATALOG } from '../../../shared/app-catalog'
import type { AppColor, AppIcon } from '../../../shared/user-apps'

const ICONS: Record<string, string | undefined> = {
  bills,
  'follow-ups': followUps,
  meetings,
  'release-notes': releaseNotes,
  research,
  'weekly-report': weeklyReport
}

/** One of ours as the page offers it (`id`), or as the person has it (`origin`, `catalogId`). */
export type Tile = { icon: AppIcon; color: AppColor; id?: string; origin?: string; catalogId?: string | null }

/** Its own icon, for one of ours whose icon and colour nobody changed; everything else keeps the plain tile. */
export function ownIcon(app: Tile): string | undefined {
  const c = CATALOG.find((x) => x.id === (app.origin ? app.origin === 'ours' && app.catalogId : app.id))
  return c && c.icon === app.icon && c.color === app.color ? ICONS[c.id] : undefined
}
