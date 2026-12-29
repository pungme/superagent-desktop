import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CATALOG, type CatalogApp } from '../shared/app-catalog'
import freezer from './catalog/freezer.html?raw'
import readingList from './catalog/reading-list.html?raw'
import workoutLog from './catalog/workout-log.html?raw'
import birthdays from './catalog/birthdays.html?raw'
import habits from './catalog/habits.html?raw'
import { fingerprint, keepVersion } from './user-app-files'
import { allAppRows, setAppRow } from './user-apps-store'
import { reloadApp } from './user-app-view'
import { createUserApp, listUserApps, openUserApp, pathsOf, tellApps } from './user-apps'
import { getDb } from './store'

/** Our own apps: copied into the person's apps when added, and theirs from then on. */
const PAGES: Record<string, string> = {
  freezer,
  'reading-list': readingList,
  'workout-log': workoutLog,
  birthdays,
  habits
}

function writePage(appId: string, c: CatalogApp): void {
  const p = pathsOf(appId)
  writeFileSync(join(p.files, 'index.html'), PAGES[c.id])
  keepVersion(p)
  setAppRow(getDb(), appId, {
    origin: 'ours',
    catalogId: c.id,
    version: c.version,
    sourceHash: fingerprint(p.files)
  })
}

/** Add one of ours and show it. One that is there already is just opened. */
export function addCatalogApp(catalogId: string): { id: string } | null {
  const c = CATALOG.find((x) => x.id === catalogId)
  if (!c) return null
  const have = listUserApps().find((a) => a.catalogId === c.id)
  const id = have?.id ?? createUserApp(c).id
  if (!have) {
    writePage(id, c)
    tellApps()
  }
  openUserApp(id)
  return { id }
}

/** A newer page of ours replaces a copy nobody changed. A changed one is the person's and stays. */
export function updateCatalogApps(): void {
  for (const a of allAppRows(getDb())) {
    const c = CATALOG.find((x) => x.id === a.catalogId)
    if (!c || c.version <= a.version) continue
    try {
      if (fingerprint(pathsOf(a.id).files) !== a.sourceHash) continue
      writePage(a.id, c)
      reloadApp(a.id)
    } catch (e) {
      console.error('[user-apps] could not update', a.id, e)
    }
  }
}
