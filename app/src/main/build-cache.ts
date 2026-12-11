import { execFile } from 'child_process'
import { createHash } from 'crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { homedir } from 'os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path'

/**
 * A new agent worktree starts from cold caches. What can be shared safely, and how:
 *
 *  - TypeScript's incremental state: `.cache/tsc/*.tsbuildinfo` (written by this app's `typecheck`
 *    scripts) and any `*.tsbuildinfo` at a repo's root or one folder down (`tsc -b`'s default place,
 *    other projects). It stores paths RELATIVE to its own folder and a hash per file, so a clone of
 *    the main checkout's file placed at the same relative place is valid in the new copy and the
 *    first typecheck only re-checks what differs (measured: 5.0 s → 1.4 s wall for the node project).
 *    Each copy has its own file (seeded by a copy-on-write clone, then written by that copy only).
 *  - iOS DerivedData (`seedDerivedData`): Xcode keys it by the workspace/project PATH
 *    (`derivedDataName`), so a new copy always starts with an empty folder. Its `Build` folder is
 *    cloned from the warmest one of the same project (the main checkout's, else the most recent
 *    sibling copy's) under the copy's own name, and `info.plist`'s WorkspacePath is set to the copy.
 *    A build given a fresh `-derivedDataPath` gets the same (`seedDerivedDataPath`, called before
 *    the command runs).
 *  - node_modules/.vite (vite's dependency pre-bundle) and node_modules/.cache: shared already, a
 *    copy's node_modules is a link to the main checkout's (files.ts). Playwright's browsers live in
 *    ~/Library/Caches/ms-playwright, one per Mac. Xcode's module caches (DerivedData/ModuleCache.noindex,
 *    SDKExplicitPrecompiledModules) are per Mac for every default-DerivedData build.
 *
 * Every step is best-effort and never overwrites: a failure leaves the copy exactly as cold as before.
 */

export const CACHE_DIR = '.cache'

const run = (cmd: string, args: string[], timeout = 60_000): Promise<boolean> =>
  new Promise((res) => execFile(cmd, args, { timeout }, (err) => res(!err)))

export type Clone = (from: string, to: string) => Promise<boolean>
// APFS copy-on-write. Elsewhere a real copy of a build cache costs more than a cold build
// saves, so the copy simply stays cold (every step here is best-effort anyway).
export const cloneDir: Clone = (from, to) =>
  process.platform === 'darwin' ? run('/bin/cp', ['-cR', from, to]) : Promise.resolve(false)

const SKIP_DIRS = new Set(['node_modules', 'Pods', 'DerivedData', 'build', 'dist', 'out'])
const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** The repo root and its first-level folders (not hidden, not dependencies): where caches sit. */
function homes(root: string): string[] {
  const out = [root]
  try {
    for (const e of readdirSync(root, { withFileTypes: true }))
      if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name))
        out.push(join(root, e.name))
  } catch {
    // unreadable: only the root
  }
  return out
}

/** The project folders of a repo that keep a `.cache/tsc` (the root and one level down: `app/`). */
export function cacheHomes(root: string): string[] {
  return homes(root).filter((d) => isDir(join(d, CACHE_DIR, 'tsc')))
}

/** Loose `*.tsbuildinfo` files at the root and one level down (tsc -b / tsBuildInfoFile defaults). */
export function looseBuildInfo(root: string): string[] {
  const out: string[] = []
  for (const d of homes(root)) {
    try {
      for (const e of readdirSync(d, { withFileTypes: true }))
        if (e.isFile() && e.name.endsWith('.tsbuildinfo')) out.push(join(d, e.name))
    } catch {
      // skip
    }
  }
  return out
}

/** What a checkout holds that can be seeded: its .cache/tsc folders and loose tsbuildinfo files. */
function cacheItems(root: string): { path: string; t: number }[] {
  const at = (p: string): { path: string; t: number } | null => {
    try {
      return { path: p, t: statSync(p).mtimeMs }
    } catch {
      return null
    }
  }
  return [
    ...cacheHomes(root).map((h) => at(join(h, CACHE_DIR, 'tsc'))),
    ...looseBuildInfo(root).map(at)
  ].filter((x): x is { path: string; t: number } => x != null)
}

/**
 * The other agent copies of the same repo, as checkouts (real folders, never links): for a repo
 * project `<main>/.worktrees/<copy>`, for a repo in a folder of repos `<folder>/.worktrees/<copy>/<repo>`.
 */
export function siblingCheckouts(mainRoot: string, except: string): string[] {
  const out: string[] = []
  const add = (holder: string, sub: string | null): void => {
    let names: string[] = []
    try {
      names = readdirSync(holder)
    } catch {
      return
    }
    for (const n of names) {
      const p = sub ? join(holder, n, sub) : join(holder, n)
      if (p === except || n.endsWith('.json')) continue
      try {
        if (lstatSync(p).isDirectory() && existsSync(join(p, '.git'))) out.push(p)
      } catch {
        // gone
      }
    }
  }
  add(join(mainRoot, '.worktrees'), null)
  add(join(dirname(mainRoot), '.worktrees'), basename(mainRoot))
  return out
}

/**
 * Seed a new copy's caches (same relative places): from the most recently written sibling copy's
 * (agents typecheck in their copies, and a sibling's file matches the new copy exactly, see below),
 * else from the main checkout's. Never
 * overwrites what the copy already has. Returns what was seeded.
 */
export async function seedBuildCaches(
  mainRoot: string,
  copyRoot: string,
  clone: Clone = cloneDir,
  ddRoot: string = DERIVED_DATA
): Promise<string[]> {
  const seeded: string[] = []
  // Each relative place once: the newest sibling copy's first, the main checkout's only when no
  // sibling has one. A copy's node_modules is a link, and TypeScript records the files it reaches
  // through it by their REAL path, relative to the tsbuildinfo: a sibling at the same depth
  // (.worktrees/<copy>/…) wrote the very same relative paths; the main checkout, one or two levels
  // up, did not, and its file only saves the project's own sources.
  const best = new Map<string, { path: string; t: number; main: boolean }>()
  for (const sib of siblingCheckouts(mainRoot, copyRoot))
    for (const it of cacheItems(sib)) {
      const rel = relative(sib, it.path)
      const cur = best.get(rel)
      if (!cur || it.t > cur.t) best.set(rel, { ...it, main: false })
    }
  for (const it of cacheItems(mainRoot)) {
    const rel = relative(mainRoot, it.path)
    if (!best.has(rel)) best.set(rel, { ...it, main: true })
  }
  for (const [rel, from] of best) {
    const to = join(copyRoot, rel)
    if (existsSync(to)) continue
    try {
      mkdirSync(dirname(to), { recursive: true })
    } catch {
      continue
    }
    if (await clone(from.path, to)) seeded.push(to)
  }
  seeded.push(...(await seedDerivedData(copyRoot, ddRoot, clone, mainRoot)))
  return seeded
}

// --- iOS DerivedData -------------------------------------------------------------------------------

export const DERIVED_DATA = join(homedir(), 'Library/Developer/Xcode/DerivedData')

/**
 * Xcode's DerivedData folder name for a workspace or project path: `<Name>-<28 letters>`. The letters
 * are the MD5 of the path, read as two big-endian 64-bit halves, each written as 14 base-26 digits
 * ('a' + v % 26) filled from the end. Checked against every folder with an info.plist on this Mac
 * (17 of 17 WorkspacePaths hash to their folder's name, 2026-12-01).
 */
export function derivedDataName(containerPath: string): string {
  const d = createHash('md5').update(containerPath).digest()
  const half = (off: number): string => {
    let v = d.readBigUInt64BE(off)
    const out: string[] = new Array(14)
    for (let i = 13; i >= 0; i--) {
      out[i] = String.fromCharCode(97 + Number(v % 26n))
      v /= 26n
    }
    return out.join('')
  }
  const name = basename(containerPath).replace(/\.(xcodeproj|xcworkspace)$/, '')
  return `${name}-${half(0)}${half(8)}`
}

/** Xcode projects and workspaces at a repo's root and one level down (not inside a .xcodeproj). */
export function xcodeContainers(root: string): string[] {
  const out: string[] = []
  for (const d of homes(root)) {
    try {
      for (const e of readdirSync(d, { withFileTypes: true }))
        if (e.isDirectory() && /\.(xcodeproj|xcworkspace)$/.test(e.name)) out.push(join(d, e.name))
    } catch {
      // skip
    }
  }
  return out
}

/** The WorkspacePath an Xcode DerivedData folder was made for (null: unreadable). */
export function workspacePathOf(ddDir: string): string | null {
  try {
    const m = /<key>WorkspacePath<\/key>\s*<string>([^<]*)<\/string>/.exec(
      readFileSync(join(ddDir, 'info.plist'), 'utf8')
    )
    return m ? decodeXml(m[1]) : null
  } catch {
    return null
  }
}
const decodeXml = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
const encodeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A DerivedData folder still being written (a build in it) is not cloned: it may be half-written. */
export const BUSY_MS = 90_000
const BUILD_DB = 'Build/Intermediates.noindex/XCBuildData/build.db'

function lastBuilt(ddDir: string): number | null {
  try {
    return statSync(join(ddDir, BUILD_DB)).mtimeMs
  } catch {
    try {
      return statSync(join(ddDir, 'Build/Products')).mtimeMs
    } catch {
      return null
    }
  }
}

/**
 * Where a copy's container (`<root>/.worktrees/<copy>/<tail>`) is in the main checkout, and the
 * project root whose `.worktrees` holds its siblings. Null when it is not in an agent copy.
 */
export function mainOf(containerPath: string): { root: string; tail: string } | null {
  const m = /^(.*?)\/\.worktrees\/[^/]+\/(.+)$/.exec(containerPath)
  return m ? { root: m[1], tail: m[2] } : null
}

/**
 * The warmest DerivedData for a container: its own folder when it already has a build, else the
 * main checkout's, else the most recently built sibling copy's (`<root>/.worktrees/<any>/<tail>`).
 * Folders built in the last BUSY_MS are skipped. Null when there is none.
 */
export function warmDerivedData(
  containerPath: string,
  ddRoot: string = DERIVED_DATA,
  now: number = Date.now()
): string | null {
  const usable = (dir: string): number | null => {
    const t = lastBuilt(dir)
    return t != null && now - t >= BUSY_MS ? t : null
  }
  const own = join(ddRoot, derivedDataName(containerPath))
  if (usable(own) != null) return own
  const main = mainOf(containerPath)
  const mainPath = main ? join(main.root, main.tail) : containerPath
  const mainDd = join(ddRoot, derivedDataName(mainPath))
  if (mainDd !== own && usable(mainDd) != null) return mainDd
  if (!main) return null
  const prefix = basename(containerPath).replace(/\.(xcodeproj|xcworkspace)$/, '') + '-'
  let best: { dir: string; t: number } | null = null
  let names: string[] = []
  try {
    names = readdirSync(ddRoot)
  } catch {
    return null
  }
  for (const n of names) {
    if (!n.startsWith(prefix) || n.length !== prefix.length + 28) continue
    const dir = join(ddRoot, n)
    if (dir === own) continue
    const ws = workspacePathOf(dir)
    const sib = ws ? mainOf(ws) : null
    if (!sib || sib.root !== main.root || sib.tail !== main.tail) continue
    const t = usable(dir)
    if (t != null && (!best || t > best.t)) best = { dir, t }
  }
  return best?.dir ?? null
}

/** Put a DerivedData folder in place for `containerPath`: Build cloned, info.plist written. */
async function placeDerivedData(
  from: string,
  to: string,
  containerPath: string,
  clone: Clone,
  extra: string[] = []
): Promise<boolean> {
  if (existsSync(to)) return false
  // Built beside it and renamed in: an xcodebuild that starts meanwhile never sees half a folder.
  const tmp = `${to}.seeding-${process.pid}-${Date.now().toString(36)}`
  try {
    mkdirSync(tmp, { recursive: true })
    if (!(await clone(join(from, 'Build'), join(tmp, 'Build')))) throw new Error('clone failed')
    for (const x of extra) if (existsSync(x)) await clone(x, join(tmp, basename(x)))
    const plist =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0">\n<dict>\n\t<key>LastAccessedDate</key>\n' +
      `\t<date>${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</date>\n` +
      `\t<key>WorkspacePath</key>\n\t<string>${encodeXml(containerPath)}</string>\n</dict>\n</plist>\n`
    writeFileSync(join(tmp, 'info.plist'), plist)
    if (existsSync(to)) throw new Error('taken meanwhile')
    renameSync(tmp, to)
    return true
  } catch {
    rmSync(tmp, { recursive: true, force: true })
    return false
  }
}

/**
 * Seed the default DerivedData of every Xcode project/workspace in a new copy from the warmest one
 * of the same project. The containers are the copy's own and, by the same relative path, the main
 * checkout's and its siblings': a generated project (xcodegen, as in the iOS app) is not in git, so
 * a fresh copy has none until its first `make build`, and Xcode keys DerivedData by the path it WILL
 * have. Never replaces a folder that exists. Returns the folders made.
 */
export async function seedDerivedData(
  copyRoot: string,
  ddRoot: string = DERIVED_DATA,
  clone: Clone = cloneDir,
  mainRoot?: string
): Promise<string[]> {
  if (!isDir(ddRoot)) return []
  const rels = new Set(xcodeContainers(copyRoot).map((c) => relative(copyRoot, c)))
  if (mainRoot)
    for (const root of [mainRoot, ...siblingCheckouts(mainRoot, copyRoot)])
      for (const c of xcodeContainers(root)) rels.add(relative(root, c))
  const out: string[] = []
  for (const rel of rels) {
    const c = join(copyRoot, rel)
    const to = join(ddRoot, derivedDataName(c))
    if (existsSync(to)) continue
    const from = warmDerivedData(c, ddRoot)
    if (from && (await placeDerivedData(from, to, c, clone))) out.push(to)
  }
  return out
}

/** Words of a shell command, quotes removed (enough for xcodebuild's flags). */
function words(command: string): string[] {
  const out: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(command))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

/**
 * Before an `xcodebuild … -derivedDataPath <dir>` runs: when <dir> does not exist yet, fill it from
 * the warmest DerivedData of the same project (its Build folder, and the Mac's module caches a
 * default build would share), so a "clean" folder of its own does not compile the whole app from
 * nothing. Returns the folder seeded, or null (not such a command, folder there already, no warm
 * source, or the clone failed: the build then runs cold as before). Never throws.
 */
export async function seedDerivedDataPath(
  command: string,
  cwd: string,
  ddRoot: string = DERIVED_DATA,
  clone: Clone = cloneDir
): Promise<string | null> {
  try {
    if (!/\bxcodebuild\b/.test(command) || !/-derivedDataPath\b/.test(command)) return null
    // The first xcodebuild of the command line, up to a separator.
    const all = words(command)
    const start = all.findIndex((w) => /(^|\/)xcodebuild$/.test(w))
    if (start < 0) return null
    const argv: string[] = []
    let dir: string | null = null
    for (let i = start + 1; i < all.length; i++) {
      if (['&&', '||', ';', '|'].includes(all[i])) break
      argv.push(all[i])
    }
    let at = cwd
    // `cd X && xcodebuild …`: the build runs in X.
    const cd = /(?:^|[;&]\s*)cd\s+("[^"]+"|'[^']+'|\S+)\s*&&[^;]*\bxcodebuild\b/.exec(command)
    if (cd) at = resolve(cwd, cd[1].replace(/^["']|["']$/g, ''))
    let container: string | null = null
    for (let i = 0; i < argv.length - 1; i++) {
      if (argv[i] === '-derivedDataPath') dir = argv[i + 1]
      if (argv[i] === '-project' || argv[i] === '-workspace') container = argv[i + 1]
    }
    if (!dir) return null
    const target = isAbsolute(dir) ? dir : resolve(at, dir.replace(/^~(?=\/)/, homedir()))
    if (existsSync(target)) return null
    if (container) container = resolve(at, container)
    else {
      const here = readdirSync(at).filter((n) => /\.(xcworkspace|xcodeproj)$/.test(n))
      // xcodebuild's own rule: a workspace first, else the one project.
      const pick =
        here.find((n) => n.endsWith('.xcworkspace')) ?? (here.length === 1 ? here[0] : null)
      if (!pick) return null
      container = join(at, pick)
    }
    const from = warmDerivedData(container, ddRoot)
    if (!from) return null
    mkdirSync(dirname(target), { recursive: true })
    const shared = ['ModuleCache.noindex', 'SDKExplicitPrecompiledModules'].map((n) =>
      join(ddRoot, n)
    )
    return (await placeDerivedData(from, target, container, clone, shared)) ? target : null
  } catch {
    return null
  }
}
