import type Database from 'better-sqlite3'
import { readStripApps, STRIP_APPS_KEY } from '../shared/strip-apps'

/** Run against main's open store, never a renderer's possibly incomplete settings mirror.
 * hadStore is captured before schema creation: an existing schema is durable evidence of an
 * installation even if onboarding was lost and the person has no projects left. */
export function stripAppsStartup(
  db: Database.Database,
  hadStore: boolean,
  local: string | null
): string {
  return db.transaction(() => {
    const get = (key: string): string | null =>
      (db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)
        ?.value ?? null
    const saved = get(STRIP_APPS_KEY)
    const membership = readStripApps(saved ?? local, hadStore, get('apps.buildsHidden') === '1')
    const raw = JSON.stringify(membership)
    db.prepare(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
    ).run(STRIP_APPS_KEY, raw)
    return raw
  })()
}
