import { execFile } from 'child_process'
import { app, ipcMain } from 'electron'
import { existsSync, lstatSync, readdirSync, realpathSync } from 'fs'
import { rm } from 'fs/promises'
import { homedir, tmpdir } from 'os'
import { dirname, join, sep } from 'path'
import { TRIM_KEEP_WORDS } from '../shared/sim-trim'
import { rankItems, sizeText, type BigItem } from '../shared/big-items'
import { heldBy } from '../shared/held-folders'
import {
  CACHE_BUSY_MS,
  PROVABLE_IDLE_MS,
  cacheId,
  cacheRefusal,
  cacheRoots,
  cachesIn,
  emptyCache,
  openUnder,
  parseDu,
  provable,
  refusalText,
  taggedIn,
  type BigCache,
  type Inside
} from './big-caches'
import { trackChild } from './cleanup-children'
import { derivedDataCandidates } from './disk-sweep-rules'
import { recentTouch } from './disk-sweep-leftovers'
import { healthLog } from './health'
import { heldNow } from './held-folders'
import { getFullTree, kvGet, kvSet } from './store'
import { broadcastToWindows } from './util'

/**
 * The biggest things left on the disk that Superagent knows about, each with why it is still there: the
 * simulators, Xcode's folders, the agents' own copies and other apps' caches. Measured in the background at the
 * lowest priority, after a clean-up or when the figures are six hours old; shown in Settings → Advanced and in
 * the low-disk notice. Only a cache can be deleted from here, and only by the person's click.
 */
const KEY = 'disk.biggest'
const STALE_MS = 6 * 3_600_000

export interface Biggest {
  at: number
  items: BigItem[]
  caches: BigCache[]
}

/** A test run measures and deletes only inside a made-up home in the temp folder, or nowhere. */
export function cleanHome(): string | null {
  const fake = process.env.COVE_E2E_CLEAN_HOME
  if (!process.env.COVE_USER_DATA && !process.env.COVE_PERF_DATA) return homedir()
  if (!fake || app.isPackaged) return null
  try {
    const real = realpathSync(fake)
    return real.startsWith(realpathSync(tmpdir()) + sep) ? real : null
  } catch {
    return null
  }
}

function run(cmd: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve) =>
    trackChild(
      // du and lsof exit 1 when one entry could not be read; what they printed still counts.
      execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (_e, out) => resolve(String(out ?? '')))
    )
  )
}

/** Sizes of a folder's first levels, niced. Never a project or a worktree: only the folders named below. */
const du = (path: string, depth: number): Promise<Map<string, number>> =>
  run('/usr/bin/nice', ['-n', '19', '/usr/bin/du', '-xk', '-d', String(depth), path], 180_000).then(parseDu)

/** The whole answer or null: a program cut off, failed or not found must never read as "nothing there". */
function runWhole(cmd: string, args: string[], timeout: number): Promise<string | null> {
  return new Promise((resolve) =>
    trackChild(
      // Without a UTF-8 locale lsof writes "Café" as "Caf\xc3\xa9", which matches no path; the app has none.
      execFile(
        cmd,
        args,
        { timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } },
        (e, out) => resolve(e ? null : String(out ?? ''))
      )
    )
  )
}

/** Every open file of this user; null when that could not be read completely (then nothing is deleted). */
export async function openFiles(cmd = '/usr/sbin/lsof'): Promise<string | null> {
  const out = await runWhole(cmd, ['-nP', '-u', String(process.getuid?.() ?? ''), '-Fcn'], 30_000)
  // This process always has files open: a list without it is not the whole list.
  return out?.includes(`p${process.pid}\n`) ? out : null
}

/** Looks all the way down: a build writes far below its top. null when a part could not be read. */
export async function lookInside(path: string, minutes: number): Promise<Inside | null> {
  const [git, heads, recent] = await Promise.all([
    runWhole('/usr/bin/find', [path, '-name', '.git', '-print', '-quit'], 60_000),
    runWhole('/usr/bin/find', [path, '-name', 'HEAD', '-type', 'f', '-print0'], 60_000),
    runWhole('/usr/bin/find', [path, '-mmin', `-${minutes}`, '-print', '-quit'], 60_000)
  ])
  if (git === null || heads === null || recent === null) return null
  const folder = (p: string): boolean => !!lstatSync(p, { throwIfNoEntry: false })?.isDirectory()
  const bare = heads.split('\0').some((h) => h && folder(join(dirname(h), 'objects')) && folder(join(dirname(h), 'refs')))
  return { git: git !== '', bare, recent: recent !== '' }
}

/** Git keeps something in it: then it is work, whatever it is marked. Unknown (not a repository) is fine. */
async function tracked(path: string): Promise<boolean> {
  return (await run('/usr/bin/git', ['-C', path, 'ls-files', '--', '.'], 30_000)).trim() !== ''
}

const ago = (ms: number): string => {
  const h = Math.max(0, ms) / 3_600_000
  return h < 1 ? 'in the last hour' : h < 48 ? `${Math.round(h)} hours ago` : `${Math.round(h / 24)} days ago`
}

async function caches(home: string, now: number): Promise<BigCache[]> {
  const out: BigCache[] = []
  const held = heldNow()
  for (const root of cacheRoots(home)) if (existsSync(root)) out.push(...cachesIn(root, await du(root, 2)))
  for (const ws of getFullTree().flatMap((g) => g.workspaces)) {
    if (home !== homedir() && !ws.path.startsWith(home + sep)) continue
    for (const path of await taggedIn(ws.path)) {
      // Not even offered: an agent's folder, or one with a repository in it (a delete would be refused).
      if (!held || heldBy(path, held)) continue
      const bytes = (await du(path, 0)).get(path) ?? 0
      if (bytes < 1024 ** 3 || (await tracked(path))) continue
      const inside = await lookInside(path, 10)
      if (!inside || inside.git || inside.bare) continue
      out.push({
        id: cacheId(path),
        path,
        root: ws.path,
        app: ws.name,
        title: `${ws.name}: ${path.slice(ws.path.length + 1)}`,
        bytes,
        touchedAt: recentTouch(path, 2, 1000),
        tagged: true
      })
    }
  }
  return out.map((c) => ({ ...c, touchedAt: Math.min(c.touchedAt, now) }))
}

/** Look at everything, read-only. */
export async function measureBiggest(now = Date.now()): Promise<Biggest | null> {
  const home = cleanHome()
  if (!home) return null
  const items: BigItem[] = []
  if (home === homedir()) {
    const { trimPlan } = await import('./sim-cleanup')
    for (const { device, keep } of await trimPlan('manual').catch(() => []))
      items.push({
        id: `sim:${device.udid}`,
        kind: 'simulator',
        title: `${device.name} simulator`,
        detail: keep
          ? `${TRIM_KEEP_WORDS[keep]}${keep === 'held' || keep === 'in-use' ? '; cleared when it is free' : ''}`
          : 'its apps and system files',
        bytes: device.sizeBytes,
        canDelete: false
      })
    const { foldersView } = await import('./conductor-cleanup')
    const f = foldersView()
    if (f.bytes)
      items.push({
        id: 'agents',
        kind: 'agents',
        title: 'Agent folders',
        detail: `${f.count} copies agents work in; each goes once its work is on main`,
        bytes: f.bytes,
        canDelete: false
      })
  }
  const xcode = join(home, 'Library', 'Developer', 'Xcode')
  const dd = join(xcode, 'DerivedData')
  if (existsSync(dd)) {
    const sizes = await du(dd, 1)
    const builds = derivedDataCandidates(dd)
    const fresh = builds.filter((b) => now - b.mtimeMs < 3 * 3_600_000).length
    const inBuilds = builds.reduce((n, b) => n + (sizes.get(b.path) ?? 0), 0)
    items.push({
      id: 'builds',
      kind: 'builds',
      title: 'Xcode build folders',
      detail: `${builds.length} project copies, ${fresh} built in the last 3 hours; older ones go by themselves`,
      bytes: inBuilds,
      canDelete: false
    })
    items.push({
      id: 'xcode-shared',
      kind: 'xcode',
      title: "Xcode's shared cache",
      detail: 'used by every build',
      bytes: Math.max(0, (sizes.get(dd) ?? 0) - inBuilds),
      canDelete: false
    })
  }
  const support = join(xcode, 'iOS DeviceSupport')
  if (existsSync(support))
    items.push({
      id: 'device-support',
      kind: 'xcode',
      title: "Xcode's files for connected iPhones",
      detail: 'copied from a device when it is plugged in',
      bytes: (await du(support, 0)).get(support) ?? 0,
      canDelete: false
    })
  const found = await caches(home, now)
  for (const c of found)
    items.push({
      id: c.id,
      kind: 'cache',
      title: c.title,
      detail: cacheRoots(home).includes(c.root)
        ? `cache · last changed ${ago(now - c.touchedAt)}`
        : `build folder, with anything saved in it by hand · last changed ${ago(now - c.touchedAt)}`,
      bytes: c.bytes,
      canDelete: true,
      path: c.path
    })
  return { at: now, items: rankItems(items), caches: found }
}

export function lastBiggest(): Biggest | null {
  try {
    return JSON.parse(kvGet(KEY) ?? 'null') as Biggest | null
  } catch {
    return null
  }
}

function keep(b: Biggest): Biggest {
  kvSet(KEY, JSON.stringify(b))
  broadcastToWindows('disk:biggest', { at: b.at, items: b.items })
  return b
}

let measuring: Promise<Biggest | null> | null = null
/** Measure again when the figures are old (or `now`), one at a time; the known ones when it cannot. */
export async function refreshBiggest(now = false): Promise<Biggest | null> {
  const known = lastBiggest()
  if (!now && known && Date.now() - known.at < STALE_MS) return known
  measuring ??= measureBiggest()
    .then((b) => (b ? keep(b) : null))
    .catch(() => null)
    .finally(() => (measuring = null))
  return (await measuring) ?? known
}

/** Drops what is gone from the list the window shows. */
function forget(id: string, known: Biggest): void {
  const now = lastBiggest() ?? known
  keep({
    ...now,
    items: now.items.filter((i) => i.id !== id),
    caches: now.caches.filter((x) => x.id !== id)
  })
}

/** For the clean-up agent: one of the caches that are certain to come back by themselves, and nothing else. */
export async function clearProvable(id: string): Promise<{ freed: number } | { refused: string }> {
  const home = cleanHome()
  const known = lastBiggest()
  const c = known?.caches.find((x) => x.id === id)
  if (!home || !known || !c) return { refused: 'no longer on the list' }
  if (!provable({ ...c, touchedAt: recentTouch(c.path, 3, 4000) }, home, Date.now()))
    return { refused: 'only the person may decide this one' }
  const inside = await lookInside(c.path, PROVABLE_IDLE_MS / 60_000)
  const refused = cacheRefusal(c, home, await openFiles(), inside, heldNow())
  if (refused) return { refused: refusalText(refused, c.title) }
  await emptyCache(c.path)
  const freed = Math.max(0, c.bytes - ((await du(c.path, 0)).get(c.path) ?? 0))
  kvSet('disk.totalFreed', String(Number(kvGet('disk.totalFreed') ?? 0) + freed))
  forget(id, known)
  return { freed }
}

/** The person's click on Delete. The id must be one the last look found; everything else is judged afresh. */
export async function deleteBigCache(id: unknown): Promise<{ ok: boolean; freed: number; text: string }> {
  const home = cleanHome()
  const known = lastBiggest()
  const c = typeof id === 'string' ? known?.caches.find((x) => x.id === id) : undefined
  if (!home || !known || !c) return { ok: false, freed: 0, text: 'That is no longer on the list.' }
  const roots = [...cacheRoots(home), ...getFullTree().flatMap((g) => g.workspaces.map((w) => w.path))]
  const work = !cacheRoots(home).includes(c.root) && (await tracked(c.path))
  const inside = await lookInside(c.path, CACHE_BUSY_MS / 60_000)
  const refused = roots.includes(c.root) && !work
    ? cacheRefusal(c, home, await openFiles(), inside, heldNow())
    : ({ why: 'not-a-cache' } as const)
  if (refused && refused.why !== 'gone')
    return { ok: false, freed: 0, text: refusalText(refused, c.title) }
  if (!refused) await emptyCache(c.path)
  const left = refused ? 0 : ((await du(c.path, 0)).get(c.path) ?? 0)
  const freed = refused ? 0 : Math.max(0, c.bytes - left)
  if (freed) {
    kvSet('disk.totalFreed', String(Number(kvGet('disk.totalFreed') ?? 0) + freed))
    healthLog(`cache deleted by the person: ${c.title} ${Math.round(freed / 1e6)} MB`)
  }
  forget(c.id, known)
  return { ok: true, freed, text: refused ? refusalText(refused, c.title) : `Deleted ${c.title}: ${sizeText(freed)} freed.` }
}

// --- Old "iOS DeviceSupport" folders: one per iOS version of a phone that was plugged in ---------------

export interface OldSupport {
  id: string
  path: string
  name: string
  bytes: number
  touchedAt: number
}
const SUPPORT_OLD_MS = 30 * 24 * 3_600_000

function supportIn(home: string, now: number): Omit<OldSupport, 'bytes'>[] {
  const dir = join(home, 'Library', 'Developer', 'Xcode', 'iOS DeviceSupport')
  let names: string[]
  try {
    if (realpathSync(dir) !== join(realpathSync(home), 'Library', 'Developer', 'Xcode', 'iOS DeviceSupport')) return []
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names.flatMap((name) => {
    const path = join(dir, name)
    // "iPhone18,1 27.1 (24B75)": anything else in there is not one of these.
    if (!/\d+\.\d+(\.\d+)? \(\w+\)/.test(name)) return []
    const st = lstatSync(path, { throwIfNoEntry: false })
    if (!st?.isDirectory()) return []
    const touchedAt = Math.max(st.mtimeMs, recentTouch(path, 2, 1000))
    return now - touchedAt > SUPPORT_OLD_MS ? [{ id: cacheId(path), path, name, touchedAt }] : []
  })
}

/** Those not touched for a month. Read-only; the person decides about them. */
export async function oldSupport(now = Date.now()): Promise<OldSupport[]> {
  const home = cleanHome()
  if (!home) return []
  const out: OldSupport[] = []
  for (const s of supportIn(home, now)) out.push({ ...s, bytes: (await du(s.path, 0)).get(s.path) ?? 0 })
  return out
}

/** The person ticked it. Judged again: still one of the old ones, and nothing has a file open in it. */
export async function deleteSupport(id: string): Promise<{ freed: number } | { refused: string }> {
  const s = (await oldSupport()).find((x) => x.id === id)
  if (!s) return { refused: 'it was used again or is gone' }
  const lsof = await openFiles()
  if (!lsof || openUnder(s.path, lsof).length) return { refused: 'something is using it' }
  await rm(s.path, { recursive: true, force: true })
  return { freed: s.bytes }
}

export function registerDiskBiggestIpc(): void {
  ipcMain.handle('disk:biggest', () => {
    void refreshBiggest()
    const b = lastBiggest()
    return b ? { at: b.at, items: b.items } : null
  })
  ipcMain.handle('disk:delete-cache', (_e, id: unknown) => deleteBigCache(id))
}
