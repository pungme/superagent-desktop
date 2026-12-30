import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { CATALOG, FROM_AGENT, OFFERED, type CatalogApp } from '../shared/app-catalog'
import meetings from './catalog/meetings.html?raw'
import followUps from './catalog/follow-ups.html?raw'
import weeklyReport from './catalog/weekly-report.html?raw'
import research from './catalog/research.html?raw'
import bills from './catalog/bills.html?raw'
import releaseNotes from './catalog/release-notes.html?raw'
import pageWatch from './catalog/page-watch.html?raw'
import morningBrief from './catalog/morning-brief.html?raw'
import siteCheck from './catalog/site-check.html?raw'
import bugTriage from './catalog/bug-triage.html?raw'
import paperwork from './catalog/paperwork.html?raw'
import sharedCss from './catalog/shared.css?raw'
import sharedJs from './catalog/shared.js?raw'
import { keepVersion } from './user-app-files'
import { allAppRows, setAppRow } from './user-apps-store'
import { reloadApp } from './user-app-view'
import { createUserApp, listUserApps, openUserApp, pathsOf, tellApps } from './user-apps'
import { getDb } from './store'

/** Our own apps: copied into the person's apps when added, and theirs from then on. */
const PAGES: Record<string, string> = {
  meetings,
  'follow-ups': followUps,
  'weekly-report': weeklyReport,
  research,
  bills,
  'release-notes': releaseNotes,
  'page-watch': pageWatch,
  'morning-brief': morningBrief,
  'site-check': siteCheck,
  'bug-triage': bugTriage,
  paperwork
}

/** One file that stands alone, like any app: what these pages have in common is written into each. */
const pageOf = (c: CatalogApp): string =>
  PAGES[c.id].replace('/* shared.css */', () => sharedCss).replace('/* shared.js */', () => sharedJs)

/** Only the page: what the agent handed in through FROM_AGENT is not a change to the app. */
const pageHash = (files: string): string =>
  createHash('sha256').update(readFileSync(join(files, 'index.html'))).digest('hex')

function writePage(appId: string, c: CatalogApp): void {
  const p = pathsOf(appId)
  writeFileSync(join(p.files, 'index.html'), pageOf(c))
  // There from the start, so that a page looking for it never meets an error.
  if (!existsSync(join(p.files, FROM_AGENT))) writeFileSync(join(p.files, FROM_AGENT), '[]\n')
  keepVersion(p)
  setAppRow(getDb(), appId, {
    origin: 'ours',
    catalogId: c.id,
    version: c.version,
    sourceHash: pageHash(p.files)
  })
}

/** Add one of ours and show it. One that is there already is just opened. */
export function addCatalogApp(catalogId: string): { id: string } | null {
  const c = CATALOG.find((x) => x.id === catalogId)
  if (!c) return null
  const have = listUserApps().find((a) => a.catalogId === c.id)
  if (!have && !OFFERED.includes(c)) return null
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
    if (!c || c.retired || c.version <= a.version) continue
    try {
      if (pageHash(pathsOf(a.id).files) !== a.sourceHash) continue
      writePage(a.id, c)
      reloadApp(a.id)
    } catch (e) {
      console.error('[user-apps] could not update', a.id, e)
    }
  }
}
