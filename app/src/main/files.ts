import { linkPath } from './platform-shell'
import { isUtf8 } from 'node:buffer'
import { markAgentHolder } from './agent-folders'
import { app, ipcMain, shell, nativeImage, BrowserWindow } from 'electron'
import { cleanable, isHomeBranch } from '../shared/other-branches'
import { pdfInfo, looksLikePdf } from './pdf-info'
import { pdfViewUrl } from './pdf-scheme'

/** The largest PDF the in-app viewer reads whole into memory. */
const PDF_VIEW_MAX_BYTES = 250 * 1024 * 1024
import type { WirePdfInfo } from '../shared/companion-protocol'
import { execFile, execFileSync } from 'child_process'
import { execGit } from './git-read'
import {
  readdirSync,
  realpathSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  statSync,
  existsSync,
  cpSync,
  openSync,
  readSync,
  closeSync,
  rmSync,
  rmdirSync,
  unlinkSync
} from 'fs'
import { join, relative, basename, dirname, extname, resolve, sep, isAbsolute } from 'path'
import { homedir } from 'os'
import { promises as fsp } from 'fs'
import { isRepoSet, setMembers } from './repo-set'
import { setBackgroundCountProbe } from './hooks'
import {
  KEPT_WIDTH,
  freshKeptShownImage,
  keepShownImage,
  keepShownImageAside,
  mayKeepShown,
  neverKeepShown,
  keptShownImage,
  replyImageTargets,
  setShownImagesRoot
} from './shown-images'
import { pictureThumbnail, tinyThumbnail, type Thumbnail } from './thumbnail'
import { lookAtPicture } from './picture-size'
import { coalesce } from './coalesce'
import { noteMadeWith, noteRenamed } from './copy-branch'

export const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.heic'])

export interface PublishedBackgroundTask {
  chatId: string
  toolUseId: string
  command: string
  description?: string
  startedAt: number
  output?: string
  manual?: boolean
  /** 'task': a Bash/Monitor task the agent can TaskStop (counts toward the cap); 'agent': a sub-agent; 'manual': neither. */
  kind?: 'task' | 'agent' | 'manual'
}
const backgroundTasks = new Map<string, PublishedBackgroundTask[]>()
export const countBackgroundTasks = (chatId: string): number =>
  (backgroundTasks.get(chatId) ?? []).filter((t) => t.kind === 'task').length
export const listBackgroundTasks = (chatId: string): PublishedBackgroundTask[] =>
  backgroundTasks.get(chatId) ?? []
export const stopBackgroundTask = (chatId: string, toolUseId: string): boolean => {
  const found = (backgroundTasks.get(chatId) ?? []).some((t) => t.toolUseId === toolUseId)
  if (found)
    BrowserWindow.getAllWindows().forEach((w) =>
      w.webContents.send('bg:stop', { chatId, toolUseId })
    )
  return found
}

/** Lists project files for @-mention autocomplete, skipping heavy/generated dirs. */

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  // Chats' own copies of the project (see chat-copy.ts). Each is the project
  // over again, so walking in listed every file once per conversation.
  '.worktrees',
  'dist',
  'out',
  '.next',
  'build',
  '.cache',
  'coverage',
  '.turbo',
  'target',
  '.venv',
  'venv'
])

const MAX_DEPTH = 12

/**
 * Every path under a project, shallowest first, up to a budget.
 *
 * Breadth-first, which matters more than it sounds: depth-first spent the
 * whole budget inside the first big sub-repo it walked into and returned
 * before it had even finished listing the top level — a monorepo showed nine
 * of its twenty-one entries and simply omitted the rest, with nothing to say
 * so. Level by level, the top of the tree is always complete and it is the
 * deepest, least-looked-at corners that get cut.
 *
 * Directories are named in their own right (a trailing "/") rather than being
 * inferred from the files inside them, so a directory whose contents fell
 * outside the budget still appears — and can still be opened.
 */
export function listProjectFiles(root: string, max = 8000): string[] {
  const out: string[] = []
  // A chat's copy of a folder of repos holds links to whatever in the project
  // belongs to no repo. They are the project's own folders, one step away and
  // never an ancestor, so the top level of a copy follows them — otherwise
  // half the project was missing from the chat's file list.
  const followLinks = isRepoSet(root)
  let level: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
  while (level.length && out.length < max) {
    const next: { dir: string; depth: number }[] = []
    for (const { dir, depth } of level) {
      if (out.length >= max) break
      let entries: string[]
      try {
        entries = readdirSync(dir)
      } catch {
        continue
      }
      for (const entry of entries) {
        if (out.length >= max) break
        if (SKIP_DIRS.has(entry)) continue
        const full = join(dir, entry)
        let st: ReturnType<typeof lstatSync>
        try {
          // lstat (not stat) so we can see symlinks without following them — never
          // descend into a symlinked dir, which is how directory cycles would recurse
          // forever.
          st = lstatSync(full)
        } catch {
          continue
        }
        if (st.isSymbolicLink()) {
          if (!followLinks || depth > 0) continue
          try {
            st = statSync(full)
          } catch {
            continue // dangling
          }
        }
        if (st.isDirectory()) {
          out.push(relative(root, full) + '/')
          if (depth + 1 <= MAX_DEPTH) next.push({ dir: full, depth: depth + 1 })
        } else if (st.isFile()) {
          out.push(relative(root, full))
        }
      }
    }
    level = next
  }
  return out.sort()
}

/**
 * listProjectFiles without holding the main process: the same walk (level by level, the same
 * budget, links, depth and result), but each directory is read asynchronously, a level's
 * directories at once, and entries come with their type (no lstat per file). Every chat that
 * mounts asks for its folder's files (@-mentions), so opening an agent walked the project on the
 * main thread (~60 ms of a click); one walk per folder is shared for a few seconds.
 */
export async function listProjectFilesAsync(root: string, max = 8000): Promise<string[]> {
  const out: string[] = []
  const followLinks = isRepoSet(root)
  let level: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
  while (level.length && out.length < max) {
    const next: { dir: string; depth: number }[] = []
    const read = await Promise.all(
      level.map(({ dir }) => fsp.readdir(dir, { withFileTypes: true }).catch(() => null))
    )
    for (let i = 0; i < level.length && out.length < max; i++) {
      const { dir, depth } = level[i]
      const entries = read[i]
      if (!entries) continue
      for (const ent of entries) {
        if (out.length >= max) break
        if (SKIP_DIRS.has(ent.name)) continue
        const full = join(dir, ent.name)
        let isDir = ent.isDirectory()
        let isFile = ent.isFile()
        if (ent.isSymbolicLink()) {
          if (!followLinks || depth > 0) continue
          try {
            const st = await fsp.stat(full)
            isDir = st.isDirectory()
            isFile = st.isFile()
          } catch {
            continue // dangling
          }
        }
        if (isDir) {
          out.push(relative(root, full) + '/')
          if (depth + 1 <= MAX_DEPTH) next.push({ dir: full, depth: depth + 1 })
        } else if (isFile) {
          out.push(relative(root, full))
        }
      }
    }
    level = next
  }
  return out.sort()
}

const listed = new Map<string, { at: number; files: Promise<string[]> }>()
/** One walk per folder for LIST_FRESH_MS: every chat that mounts asks for its folder's files. */
const LIST_FRESH_MS = 15_000
export function listProjectFilesShared(root: string): Promise<string[]> {
  const hit = listed.get(root)
  if (hit && Date.now() - hit.at < LIST_FRESH_MS) return hit.files
  const files = listProjectFilesAsync(root)
  listed.set(root, { at: Date.now(), files })
  for (const [k, v] of listed) if (Date.now() - v.at >= LIST_FRESH_MS) listed.delete(k)
  return files
}

/**
 * Completions for an absolute (or ~) path typed into an @-mention: the entries
 * of the directory the prefix is in, filtered by what has been typed of the
 * last segment. Directories carry a trailing "/" so the picker can keep
 * drilling. This is the one place the file picker looks outside the project —
 * for the other project in the sidebar that has the asset you mean, or any
 * folder on the disk.
 */
export function completePath(prefix: string, max = 40): string[] {
  const expanded = prefix.startsWith('~') ? join(homedir(), prefix.slice(1)) : prefix
  if (!expanded.startsWith('/')) return []
  const dir = expanded.endsWith('/') ? expanded : dirname(expanded)
  const partial = expanded.endsWith('/') ? '' : basename(expanded).toLowerCase()
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const out: string[] = []
  for (const entry of entries.sort()) {
    // Hidden entries only when the user starts typing the dot.
    if (!partial && entry.startsWith('.')) continue
    if (!entry.toLowerCase().startsWith(partial)) continue
    const full = join(dir, entry)
    let st: ReturnType<typeof statSync>
    try {
      st = statSync(full)
    } catch {
      continue
    }
    out.push(st.isDirectory() ? full + '/' : full)
    if (out.length >= max) break
  }
  // Folders first: they are what you drill into.
  return out.sort((a, b) =>
    a.endsWith('/') === b.endsWith('/') ? a.localeCompare(b) : a.endsWith('/') ? -1 : 1
  )
}

/**
 * Current git branch of a project dir, or null if it isn't a git repo. Reads
 * .git/HEAD directly (fast, no spawn); handles worktrees/submodules (.git is a
 * file "gitdir: <path>") and detached HEAD (returns a short SHA).
 */
export interface WorktreeEntry {
  path: string
  branch: string | null
  main: boolean
  /** The commit it is at, short. */
  head: string | null
}

/**
 * Parse `git worktree list --porcelain`. Stanzas separated by a blank line:
 * "worktree <path>", "HEAD <sha>", then "branch refs/heads/<name>" — absent when
 * the worktree is detached, and a lone "bare" line for a bare repo, which is not
 * a place anyone can work. The FIRST stanza is always the main working tree: the
 * folder the user opened, which must never be offered for removal.
 */
export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const out: WorktreeEntry[] = []
  for (const stanza of stdout.split(/\n\s*\n/)) {
    const raw = /^worktree (.+)$/m.exec(stanza)?.[1]
    if (!raw || /^bare$/m.test(stanza)) continue
    // Git for Windows says C:/Users/…; every path the app builds says C:\Users\….
    const path =
      process.platform === 'win32' && /^[A-Za-z]:\//.test(raw) ? raw.replace(/\//g, '\\') : raw
    const branch = /^branch refs\/heads\/(.+)$/m.exec(stanza)?.[1] ?? null
    const head = /^HEAD ([0-9a-f]{4,})/m.exec(stanza)?.[1].slice(0, 7) ?? null
    out.push({ path, branch, main: out.length === 0, head })
  }
  return out
}

/**
 * A worktree's git folder without running git. A linked worktree's `.git` is a
 * one-line file, `gitdir: <path>`; a main checkout's is the folder itself. This
 * used to be `git rev-parse --git-dir`, synchronously, once per worktree on
 * every worktree listing — and every sidebar row asked for a listing whenever
 * any agent finished a turn, so the main process froze in bursts (2026-10-22).
 * Falls back to git for anything unusual.
 */
export function gitDirFast(wtPath: string): string {
  const dotGit = join(wtPath, '.git')
  try {
    const st = statSync(dotGit)
    if (st.isDirectory()) return dotGit
    const line = readFileSync(dotGit, 'utf8').trim()
    const m = /^gitdir:\s*(.+)$/.exec(line)
    if (m) return isAbsolute(m[1]) ? m[1] : resolve(wtPath, m[1])
  } catch {
    /* not there or unreadable: ask git */
  }
  return execFileSync('git', ['rev-parse', '--git-dir'], { cwd: wtPath, encoding: 'utf8' }).trim()
}

/** The branch a worktree was cut from, recorded in its own gitdir at creation. */
function readBase(wtPath: string): string | null {
  try {
    const gd = gitDirFast(wtPath)
    const marker = join(gd, 'superagent-base')
    return existsSync(marker) ? readFileSync(marker, 'utf8').trim() || null : null
  } catch {
    // a worktree git can no longer stat: leave the base unknown
    return null
  }
}

export function gitBranch(cwd: string): string | null {
  try {
    let gitDir = join(cwd, '.git')
    if (lstatSync(gitDir).isFile()) {
      const m = readFileSync(gitDir, 'utf8').match(/gitdir:\s*(.+)/)
      if (!m) return null
      gitDir = m[1].trim()
    }
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim()
    const ref = head.match(/^ref:\s*refs\/heads\/(.+)$/)
    // `.invalid` is the placeholder git clone points HEAD at until it knows the
    // real branch — not a branch anyone is on. See isCloning.
    if (ref?.[1] === CLONE_PLACEHOLDER) return null
    return ref ? ref[1] : head.slice(0, 7)
  } catch {
    return null
  }
}

/**
 * The branch a chat's copy of a folder of repos is on: its first repo's. Null
 * for a copy that has changed no repo — it has a name put by for the first one
 * it does change, but no branch anywhere, and saying so would point at nothing.
 */
export function repoSetBranch(cwd: string): string | null {
  if (!isRepoSet(cwd)) return null
  const first = setMembers(cwd)[0]
  return first ? gitBranch(first.path) : null
}

const CLONE_PLACEHOLDER = '.invalid'

/** Whether `git clone` is still running in this repo: until it finishes, HEAD
 *  points at the `.invalid` placeholder, which the sidebar showed as a branch. */
function isCloning(cwd: string): boolean {
  try {
    return (
      readFileSync(join(cwd, '.git', 'HEAD'), 'utf8').trim() ===
      `ref: refs/heads/${CLONE_PLACEHOLDER}`
    )
  } catch {
    return false
  }
}

/**
 * How far the branch is ahead of / behind its upstream — so the sidebar can say
 * "there's something to pull". Uses git's LOCAL tracking refs only (no network
 * fetch, which could hang or prompt for credentials on a private repo), so the
 * count is accurate as of the last fetch/pull. null when there's no upstream or
 * it isn't a repo.
 */
export function gitAheadBehind(cwd: string): Promise<{ ahead: number; behind: number } | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'],
      { cwd, timeout: 5000 },
      (err, stdout) => {
        if (err) return resolve(null) // no upstream, detached, or not a repo
        const m = stdout.trim().match(/^(\d+)\s+(\d+)$/)
        // left = upstream-only (behind), right = HEAD-only (ahead).
        resolve(m ? { behind: Number(m[1]), ahead: Number(m[2]) } : null)
      }
    )
  })
}

export interface SubRepo {
  name: string
  path: string
  branch: string | null
  /** A clone still in progress — no branch yet. */
  cloning?: boolean
}

/**
 * Immediate child directories of `root` that are their own git repos — for a
 * folder that holds several repos (a monorepo-of-repos / workspace). Depth 1
 * only; skips heavy/hidden dirs and symlinks.
 */
export function gitSubrepos(root: string): SubRepo[] {
  try {
    const out: SubRepo[] = []
    for (const e of readdirSync(root, { withFileTypes: true })) {
      // isDirectory() is false for symlinks with withFileTypes, so symlinks are skipped.
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue
      const path = join(root, e.name)
      try {
        lstatSync(join(path, '.git')) // throws if not a repo
      } catch {
        continue
      }
      out.push({
        name: e.name,
        path,
        branch: gitBranch(path),
        cloning: isCloning(path) || undefined
      })
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return []
  }
}

// Cap the in-app text viewer so a stray huge/binary file can't lock up the
// renderer. Bigger files fall back to opening in the OS.
const MAX_TEXT_BYTES = 2 * 1024 * 1024
/** The file viewer's own: above 1.5 MB it shows plain text (lib/code-document.ts), so it can hold more. */
const MAX_VIEW_BYTES = 8 * 1024 * 1024

/** Local branches, the current one flagged, with the worktree that holds each. */
export function gitBranches(cwd: string): Promise<GitBranch[]> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['for-each-ref', '--format=%(refname:short)|%(HEAD)|%(worktreepath)', 'refs/heads/'],
      { cwd, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve([])
        const rows = stdout
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => {
            const [name, head, wt] = l.split('|')
            return { name, current: head === '*', worktree: wt ? wt.trim() || null : null }
          })
        resolve(rows)
      }
    )
  })
}

export interface GitBranch {
  name: string
  current: boolean
  worktree: string | null
}

export function gitCheckout(cwd: string, branch: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    execFile('git', ['checkout', branch], { cwd }, (err, _stdout, stderr) =>
      resolve(err ? { ok: false, error: (stderr || '').trim() } : { ok: true })
    )
  })
}

/**
 * A text file for a viewer/editor, or null if it's missing, too large, or not
 * decodable as UTF-8 text (so the caller can fall back to something else).
 */
export function readTextFile(path: string, maxBytes = MAX_TEXT_BYTES): string | null {
  try {
    if (statSync(path).size > maxBytes) return null
    const buf = readFileSync(path)
    // A NUL byte in the first chunk is a reliable "this is binary" signal.
    if (buf.subarray(0, 8000).includes(0)) return null
    // Latin-1 and the like would come back with "�" for every accent, and be saved that way.
    if (!isUtf8(buf)) return null
    return buf.toString('utf8')
  } catch {
    return null
  }
}

/**
 * Resolve a project-relative path and refuse anything that escapes the project
 * — a phone may only read what the project holds, never `../../.ssh`.
 */
export function resolveInside(root: string, rel: string): string | null {
  const base = resolve(root)
  const full = resolve(base, rel)
  if (full === base) return full
  return full.startsWith(base + sep) ? full : null
}

export interface WorktreeRow {
  path: string
  branch: string | null
  main: boolean
  base: string | null
  head: string | null
}

/**
 * Every worktree git knows about, main folder first. Shared by the window's
 * sidebar and by the phone, so both see the same list: git is the source of
 * truth, not anything the app recorded.
 */
const DEPENDENCY_DIRS = ['node_modules', '.venv', 'vendor', 'target']

/**
 * Where a project keeps its installed dependencies, relative to its root: at
 * the top, and one folder down. A repo whose app lives in a subfolder
 * (`app/node_modules`) is common enough that looking only at the top left
 * every fresh copy of it unable to build.
 */
export function dependencyDirs(projectPath: string): string[] {
  const out = [...DEPENDENCY_DIRS]
  try {
    for (const e of readdirSync(projectPath, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue
      for (const dep of DEPENDENCY_DIRS) {
        if (existsSync(join(projectPath, e.name, dep))) out.push(`${e.name}/${dep}`)
      }
    }
  } catch {
    // unreadable: the top level is still worth trying
  }
  return out
}

/**
 * Cut a worktree for a project: a copy of it on a branch of its own. Named
 * rather than living inside the IPC handler because the rule about when a chat
 * gets one belongs to main, not to whichever client asked — the window had its
 * own copy of it, so a chat started from the phone never got a branch and ran
 * in the project folder beside whatever else was there.
 */
export async function createWorktree(
  projectPath: string,
  opts?: {
    branch?: string
    newBranch?: string
    base?: string
    autoName?: boolean
    /** Where to put it, instead of <project>/.worktrees/<slug>. A folder of
     *  repos keeps each chat's copies together, outside any one repo. */
    dir?: string
  }
): Promise<{ path: string; branch: string; base: string | null } | null> {
  const run = (args: string[], cwd: string): Promise<{ code: number; out: string }> =>
    new Promise((resolve) =>
      execFile('git', args, { cwd, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
        resolve({
          code: err ? ((err as { code?: number }).code ?? 1) : 0,
          out: (stdout || '') + (stderr || '')
        })
      )
    )
  const slug = `wt-${Date.now().toString(36)}`
  const dir = opts?.dir ?? join(projectPath, '.worktrees', slug)
  // Keep .worktrees out of git status without touching the project's .gitignore.
  try {
    const exclude = join(projectPath, '.git', 'info', 'exclude')
    if (!opts?.dir && existsSync(join(projectPath, '.git')) && existsSync(exclude)) {
      const cur = readFileSync(exclude, 'utf8')
      if (!cur.includes('.worktrees/')) writeFileSync(exclude, cur + '\n.worktrees/\n')
    }
  } catch {
    // exclusion is best-effort
  }
  // The BASE is the project folder's current branch, resolved NOW — not
  // whatever HEAD drifts to later. A chat's work must land back where it
  // came from (worktree:merge reads the recorded base), even if the user
  // switches the project to another branch meanwhile. Detached HEAD falls
  // back to the literal commit.
  const sym = await run(['symbolic-ref', '--short', 'HEAD'], projectPath)
  const base =
    sym.code === 0 && sym.out.trim()
      ? sym.out.trim()
      : (await run(['rev-parse', 'HEAD'], projectPath)).out.trim()
  // Three ways to say which branch the worktree is on:
  //  - opts.branch: check out an EXISTING branch (feature-1) in the worktree.
  //  - opts.newBranch: create a NEW branch, optionally from opts.base.
  //  - neither: the default — a fresh auto-named superagent/ branch off base.
  let args: string[]
  let branch: string
  if (opts?.branch) {
    branch = opts.branch
    args = ['worktree', 'add', dir, branch]
  } else if (opts?.newBranch) {
    branch = opts.newBranch
    args = ['worktree', 'add', dir, '-b', branch, ...(opts.base ? [opts.base] : [])]
  } else {
    // No prefix. The branch is named for the chat, and `superagent/…` in a
    // list of your own branches reads as if it belonged to some other
    // project. Whether the app chose the name is recorded below instead.
    branch = slug
    args = ['worktree', 'add', dir, '-b', branch, ...(base ? [base] : [])]
  }
  // "The app chose this name, so it may follow the chat's title later." A
  // lazily-cut branch is named from the user's first message but is still
  // the app's choice, so it opts in explicitly.
  const autoNamed = opts?.autoName ?? (!opts?.branch && !opts?.newBranch)
  const added = await run(args, projectPath)
  if (added.code !== 0) return null
  // The folder of copies stays out of Time Machine and Spotlight (agent-folders.ts).
  if (basename(dirname(dir)) === '.worktrees') markAgentHolder(dirname(dir))
  // Record the base inside the worktree's own gitdir. `git worktree remove`
  // deletes it with everything else, and merge/status read it back.
  try {
    const gd = await run(['rev-parse', '--git-dir'], dir)
    if (gd.code === 0) {
      writeFileSync(join(gd.out.trim(), 'superagent-base'), base)
      // Which branch is the copy's own, for the phone's Keep and Throw away (copy-branch.ts).
      const start = await run(['rev-parse', 'HEAD'], dir)
      if (start.code === 0)
        noteMadeWith(gd.out.trim(), {
          branch: opts?.branch ? null : branch,
          start: start.out.trim()
        })
      // "The app picked this name, so it may rename it when the chat gets a
      // title." A branch the USER named has no marker and is never touched.
      // This replaces the old superagent/ prefix as the way to tell them
      // apart, so the prefix can go without losing the guard.
      if (autoNamed) writeFileSync(join(gd.out.trim(), 'superagent-autoname'), '1')
    }
  } catch {
    // merge falls back to the project's current branch without it
  }
  // Heavy git-ignored dependency dirs are symlinked in, not re-installed —
  // a worktree copies the SOURCE, but node_modules/.venv/target can be GBs
  // and every fresh chat would otherwise start with a broken toolchain.
  // Tracked paths are skipped (check-ignore says so); failures are logged
  // and ignored — a missing symlink just means "npm install" as before.
  const linked: string[] = []
  for (const dep of dependencyDirs(projectPath)) {
    try {
      const src = join(projectPath, dep)
      if (!existsSync(src)) continue
      const ignored = await run(['check-ignore', '-q', dep], projectPath)
      if (ignored.code !== 0) continue // tracked (or check failed) — leave it to git
      const dst = join(dir, dep)
      // One level down, the folder it sits in has to be in the copy already.
      if (existsSync(dst) || !existsSync(dirname(dst))) continue
      linkPath(src, dst)
      linked.push(dep)
      console.log(`[worktree] linked ${dep} into ${dir}`)
    } catch (err) {
      console.log(`[worktree] could not link ${dep}:`, err)
    }
  }
  // A gitignore pattern like "node_modules/" (trailing slash) matches only
  // DIRECTORIES — the symlink we just made is not one, so `git add -A`
  // during Keep would COMMIT the symlink into the repo (caught by the
  // acceptance run: an absolute scratch path landed on main). Exclude the
  // linked names explicitly, repo-locally.
  if (linked.length) {
    try {
      const exclude = join(projectPath, '.git', 'info', 'exclude')
      const cur = existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''
      const missing = linked.filter((d) => !cur.split('\n').includes(`/${d}`))
      if (missing.length) {
        writeFileSync(exclude, cur + '\n' + missing.map((d) => `/${d}`).join('\n') + '\n')
      }
    } catch {
      // best-effort; worst case is the old behavior
    }
  }
  return { path: dir, branch, base }
}

/** A branch name from what was actually asked for: "Fix the flaky auth test"
 * becomes fix-the-flaky-auth-test. Kept beside the rule that uses it so both
 * clients slug identically. */
export function branchSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
}

/**
 * Give a chat its own copy of the project, on the first message and named from
 * it. Returns the directory to work in.
 *
 * This is the rule that keeps two agents out of one checkout, so it lives here
 * rather than in a client: the window had its own copy and the phone had none,
 * which meant a chat started on the phone ran in the project folder beside
 * whatever else was already there.
 *
 * Nothing happens when the chat already has a copy, when the project is not a
 * git repo, or when git refuses — the folder itself is a working answer, and
 * losing the message would not be.
 */
/**
 * A branch name from an opening message. People ask in sentences — "can u fix
 * this please and deploy" — and slugifying that verbatim produced a branch
 * called exactly that. Drop the politeness and the filler, keep the few words
 * that say what the work is, and cap it short. Titles keep going through
 * branchSlug: those are already written to be names.
 */
const FILLER = new Set([
  'a',
  'an',
  'the',
  'this',
  'that',
  'these',
  'those',
  'it',
  'its',
  'i',
  'me',
  'my',
  'we',
  'our',
  'you',
  'u',
  'your',
  'yours',
  'can',
  'could',
  'would',
  'should',
  'will',
  'shall',
  'may',
  'might',
  'must',
  'please',
  'pls',
  'plz',
  'thanks',
  'thank',
  'thx',
  'hey',
  'hi',
  'hello',
  'ok',
  'okay',
  'and',
  'or',
  'but',
  'so',
  'then',
  'also',
  'just',
  'now',
  'again',
  'to',
  'of',
  'for',
  'in',
  'on',
  'at',
  'by',
  'with',
  'from',
  'into',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'am',
  'do',
  'does',
  'did',
  'have',
  'has',
  'had',
  'get',
  'got',
  'let',
  'lets',
  'want',
  'need',
  'if',
  'when',
  'what',
  'why',
  'how',
  'all',
  'some',
  'any',
  'very',
  'really'
])
/**
 * The words a branch is named from: the message without what Superagent puts in front of a
 * Conductor brief (its bracketed notes, a priority line, the person's verbatim words, a role
 * line). Every agent's branch was "person-s-own-words-N" (2026-12-18).
 */
export function branchHintText(text: string): string {
  let t = text
  for (let prev = ''; prev !== t;) {
    prev = t
    t = t
      .replace(/^\s*\[(?:Superagent|Conductor)\b[^\]]*\]\s*/i, '')
      .replace(/^\s*PRIORITY CHANGE from the person:[^\n]*(?:\n|$)\s*/, '')
      .replace(/^\s*The person's own words \(verbatim\)[^\n]*(?:\n[ \t]*>[^\n]*)*\s*/, '')
      .replace(/^\s*The person also wrote this turn;[^\n]*(?:\n[ \t]*>[^\n]*)*\s*/, '')
      .replace(/^\s*ROLE:\s*[\w-]+\.\s*/i, '')
  }
  return t.trim() ? t : text
}

export function branchSlugFromMessage(text: string, maxWords = 4): string {
  const words = branchHintText(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, ' ')
    .split(/[\s-]+/)
    .filter(Boolean)
  const kept = words.filter((w) => !FILLER.has(w))
  // All filler ("can you help me please") — fall back to the raw words rather
  // than to nothing, so the branch still says something.
  const chosen = (kept.length ? kept : words).slice(0, maxWords)
  return branchSlug(chosen.join('-'))
}

/**
 * Remove a chat's copy of the project, and the branch it was on. Exported
 * because the phone deletes chats too: it used to drop only the database row,
 * so a chat deleted from iOS left its worktree and branch behind and the Mac
 * went on showing a row for a conversation that no longer existed.
 */
/** Unlink every link (symlink or junction) up to `depth` folders down, never following one. */
export function unlinkLinksIn(dir: string, depth = 2): void {
  let entries: import('fs').Dirent[] = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isSymbolicLink()) {
      try {
        unlinkSync(p)
      } catch {
        try {
          rmdirSync(p)
        } catch {
          /* left for git to report */
        }
      }
    } else if (e.isDirectory() && depth > 1 && e.name !== '.git') unlinkLinksIn(p, depth - 1)
  }
}

export function removeWorktree(
  projectPath: string,
  wtPath: string,
  opts: {
    keepBranch?: boolean
    /** Asked at the last moment; false and nothing is touched (folder-use.ts, through removeCopy). */
    mayGo: () => boolean
  }
): Promise<boolean> {
  return new Promise((resolve) => {
    // The branch has to go with the folder. Removing only the worktree left the
    // branch behind for ever — "throw away" says everything it did is deleted,
    // and a repo slowly filled with branches pointing at nothing. Read it BEFORE
    // the folder goes, or there is nothing left to ask.
    execFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: wtPath }, (headErr, headOut) => {
      const branch = headErr ? '' : headOut.trim()
      if (!opts.mayGo()) return resolve(false)
      // Windows: the dependency folders linked in are junctions, which git will not
      // take apart: it stops with the folder half removed. Unlink them first (the
      // originals are untouched), and clear what is left once git is done.
      if (process.platform === 'win32') unlinkLinksIn(wtPath)
      execFile('git', ['worktree', 'remove', '--force', wtPath], { cwd: projectPath }, (err) => {
        if (!err && process.platform === 'win32' && existsSync(wtPath))
          try {
            rmSync(wtPath, { recursive: true, force: true })
          } catch {
            /* reported by the caller's own existence checks */
          }
        // Never the main line: a second checkout of `main` going must not
        // take the branch `main` with it.
        if (err || opts.keepBranch || !branch || branch === 'HEAD' || isHomeBranch(branch))
          return resolve(!err)
        // Best effort: a branch that is merged, or shared with another worktree,
        // may refuse — the folder is already gone either way.
        execFile('git', ['branch', '-D', branch], { cwd: projectPath }, () => resolve(true))
      })
    })
  })
}

export function listWorktrees(projectPath: string): Promise<WorktreeRow[]> {
  return new Promise((resolve) => {
    execGit(
      'git',
      ['worktree', 'list', '--porcelain'],
      { cwd: projectPath, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve([])
        // git always reports the RESOLVED path (/private/var/… on macOS, and
        // anywhere a project sits behind a symlink) while the app stores the
        // path the user gave it. Compared as strings the two never match, so
        // every branch looked as though it had no chat. Re-root each entry on
        // the app's spelling, using git's own main worktree as the prefix.
        const entries = parseWorktreeList(stdout)
        const gitRoot = entries[0]?.path
        const reroot = (p: string): string =>
          gitRoot && p.startsWith(gitRoot) ? projectPath + p.slice(gitRoot.length) : p
        resolve(
          entries.map((w) => ({
            ...w,
            path: reroot(w.path),
            // Where this branch goes home to, recorded when it was cut.
            base: w.main ? null : readBase(w.path)
          }))
        )
      }
    )
  })
}

/**
 * The worktrees Clean up may remove (shared/other-branches.ts): every commit
 * of theirs is in the project's main line already and nothing in them is
 * uncommitted. The main line is the remote's default branch when it says, else
 * main or master, else wherever the project folder itself is.
 */
export async function cleanableWorktrees(projectPath: string): Promise<string[]> {
  const rows = (await listWorktrees(projectPath)).filter((w) => !w.main)
  if (rows.length === 0) return []
  let home = 'HEAD'
  let homeBranch: string | null = null
  for (const ref of ['origin/HEAD', 'main', 'master']) {
    if ((await git(['rev-parse', '--verify', '-q', ref], projectPath)).code === 0) {
      home = ref
      homeBranch = ref === 'origin/HEAD' ? null : ref
      break
    }
  }
  const out: string[] = []
  for (const w of rows) {
    const merged = (await git(['merge-base', '--is-ancestor', 'HEAD', home], w.path)).code === 0
    if (!merged) continue
    const status = await git(['status', '--porcelain'], w.path)
    const dirty = status.code !== 0 || status.out.trim() !== ''
    if (cleanable({ ...w, merged, dirty }, homeBranch)) out.push(w.path)
  }
  return out
}

/** One git command, never throwing: the exit code and everything it printed. */
function git(args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) =>
    execGit('git', args, { cwd, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({
        code: err ? ((err as { code?: number }).code ?? 1) : 0,
        out: (stdout || '') + (stderr || '')
      })
    )
  )
}

/** A worktree's gitdir (<project>/.git/worktrees/<slug>), synchronously. */
const gitDirOf = (wtPath: string): string => gitDirFast(wtPath)

/**
 * Read the base branch a worktree was created from (recorded by
 * createWorktree in the worktree's gitdir). Null when missing — pre-existing
 * worktrees from before the marker, or a stripped gitdir.
 */
export function readWorktreeBase(wtPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--git-dir'], { cwd: wtPath }, (err, stdout) => {
      if (err) return resolve(null)
      try {
        const marker = join(stdout.trim(), 'superagent-base')
        resolve(existsSync(marker) ? readFileSync(marker, 'utf8').trim() || null : null)
      } catch {
        resolve(null)
      }
    })
  })
}

/**
 * Whether the app chose this worktree's branch name, and so may change it when
 * the chat gets a title. The marker says so; the legacy superagent/ prefix
 * still counts, so worktrees made before the prefix was dropped keep following
 * their chat's title.
 */
export function isAutoNamed(wtPath: string, branch: string): boolean {
  if (branch.startsWith('superagent/')) return true
  try {
    return existsSync(join(gitDirOf(wtPath), 'superagent-autoname'))
  } catch {
    return false
  }
}

/**
 * Rename the worktree's branch to follow the chat's title. Only auto-named
 * superagent/* branches are touched — if the user asked the agent for a branch
 * of their own, a title change must not yank it out from under them. Renaming
 * never moves files, so it's safe mid-session. Collisions get -2, -3, …
 */
export function renameWorktreeBranch(
  wtPath: string,
  newBranch: string
): Promise<{ ok: boolean; branch: string | null }> {
  return new Promise((resolve) => {
    execFile('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: wtPath }, (err, stdout) => {
      const current = err ? '' : stdout.trim()
      // Rename only what the app named.
      if (!current || !isAutoNamed(wtPath, current)) {
        return resolve({ ok: false, branch: current || null })
      }
      if (current === newBranch) return resolve({ ok: true, branch: current })
      const tryRename = (candidate: string, n: number): void => {
        if (n > 9) return resolve({ ok: false, branch: current })
        execFile('git', ['branch', '-m', current, candidate], { cwd: wtPath }, (renameErr) => {
          if (!renameErr)
            return void noteRenamed(wtPath, current, candidate).then(() =>
              resolve({ ok: true, branch: candidate })
            )
          tryRename(`${newBranch}-${n + 1}`, n + 1)
        })
      }
      tryRename(newBranch, 1)
    })
  })
}

/** What is not committed, new files included even where the person's git hides them (status.showUntrackedFiles). */
const STATUS = ['status', '--porcelain', '--untracked-files=all']

/**
 * Whether a worktree chat has anything the user hasn't kept: uncommitted
 * edits (dirty) or commits past its base (ahead). Drives the Keep/Throw-away
 * buttons and the delete guard.
 */
export async function worktreeStatus(
  projectPath: string,
  wtPath: string
): Promise<{ dirty: boolean; ahead: number }> {
  const st = await git(STATUS, wtPath)
  const dirty = st.code === 0 && st.out.trim().length > 0
  const base = (await readWorktreeBase(wtPath)) ?? gitBranch(projectPath) ?? 'HEAD'
  const ahead = await git(['rev-list', '--count', `${base}..HEAD`], wtPath)
  return {
    dirty,
    ahead: ahead.code === 0 ? Number(ahead.out.trim()) || 0 : 0
  }
}

/**
 * Whether git can say what is in this repository or worktree at all: its own (git looks upward, so a folder
 * without a readable `.git` is answered for by the project around it), with an index and a HEAD it can read.
 */
export async function gitReads(path: string): Promise<boolean> {
  const top = await git(['rev-parse', '--show-toplevel'], path)
  try {
    if (top.code !== 0 || realpathSync(top.out.trim()) !== realpathSync(path)) return false
  } catch {
    return false
  }
  return (await git(STATUS, path)).code === 0
}

/**
 * The same question asked where "I could not tell" must not read as "nothing there": worktreeStatus
 * answers clean when git fails, and a folder that lost its .git answers for the project around it.
 * A folder that is gone holds nothing (removing it leaves its branch alone).
 */
export async function worktreeUnkept(
  projectPath: string,
  wtPath: string
): Promise<'none' | 'changes' | 'unknown' | { baseGone: string }> {
  if (!existsSync(wtPath)) return 'none'
  const top = await git(['rev-parse', '--show-toplevel'], wtPath)
  try {
    if (top.code !== 0 || realpathSync(top.out.trim()) !== realpathSync(wtPath)) {
      // No worktree: only links to the project, or files nobody can judge.
      const own = readdirSync(wtPath, { withFileTypes: true }).some(
        (e) => !e.isSymbolicLink() && e.name !== '.DS_Store'
      )
      return own ? 'unknown' : 'none'
    }
  } catch {
    return 'unknown'
  }
  const st = await git(STATUS, wtPath)
  if (st.code !== 0) return 'unknown'
  const base = (await readWorktreeBase(wtPath)) ?? gitBranch(projectPath)
  // Gone is not unreadable: there is nothing to compare with, nor to keep onto, and that can be said.
  if (base && (await git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], wtPath)).code !== 0)
    return (await git(['rev-parse', '--verify', '--quiet', 'HEAD'], wtPath)).code === 0
      ? { baseGone: base }
      : 'unknown'
  if (st.out.trim()) return 'changes'
  if (!base) return 'unknown'
  const inside = await strandedRepos(wtPath)
  if (!inside) return 'unknown'
  if (inside.length) return 'changes'
  const ahead = await git(['rev-list', '--count', `${base}..HEAD`], wtPath)
  if (ahead.code !== 0) return 'unknown'
  return ahead.out.trim() === '0' ? 'none' : 'changes'
}

/** stdout alone, NUL-separated; null when git fails. Room for the index of a very large repo. */
function gitList(args: string[], cwd: string): Promise<string[] | null> {
  return new Promise((resolve) =>
    execGit('git', args, { cwd, maxBuffer: 256 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? null : String(stdout).split('\0').filter(Boolean))
    )
  )
}

/**
 * Repositories inside this copy whose work would go with it. Git records a repo in a repo as a pointer to
 * a commit, never its files, so a Keep "succeeded" and the removal of the copy then took the only place
 * that had them (2026-12-26). A submodule the project knows is fine while all of it is on its remote; its
 * own git folder belongs to this worktree and goes with it. Relative names; null: git could not say.
 */
export async function strandedRepos(wtPath: string): Promise<string[] | null> {
  const [index, status] = await Promise.all([
    gitList(['ls-files', '-s', '-z'], wtPath),
    gitList([...STATUS, '-z', '--ignore-submodules=all'], wtPath)
  ])
  if (!index || !status) return null
  const links = index
    .filter((l) => l.startsWith('160000 '))
    .map((l) => l.slice(l.indexOf('\t') + 1))
    .filter((p) => existsSync(join(wtPath, p, '.git')))
  // With every new file listed by name, a folder is only ever a repo of its own.
  const out = status.filter((l) => /^\?\? .*\/$/.test(l)).map((l) => l.slice(3, -1))
  if (!links.length) return out
  const known = new Set(
    (
      (await gitList(['config', '-z', '-f', '.gitmodules', '--get-regexp', '\\.path$'], wtPath)) ?? []
    ).map((l) => l.slice(l.indexOf('\n') + 1))
  )
  const base = await readWorktreeBase(wtPath)
  for (const p of links) {
    if (!known.has(p) || (await submoduleAtRisk(wtPath, p, base))) out.push(p)
    else {
      const deeper = await strandedRepos(join(wtPath, p))
      if (!deeper) return null
      out.push(...deeper.map((d) => `${p}/${d}`))
    }
  }
  return out
}

/** Whether a submodule holds edits, commits or a stash that no remote of it has. */
async function submoduleAtRisk(wtPath: string, path: string, base: string | null): Promise<boolean> {
  const sub = join(wtPath, path)
  const st = await git([...STATUS, '--ignore-submodules=all'], sub)
  if (st.code !== 0 || st.out.trim()) return true
  // The commit the project already points at came from somewhere, also in a shallow clone whose
  // remote branches do not reach it.
  const at = base ? await git(['rev-parse', '--verify', '--quiet', `${base}:${path}`], wtPath) : null
  const had = at?.code === 0 ? at.out.trim() : ''
  const not = had && (await git(['cat-file', '-e', `${had}^{commit}`], sub)).code === 0 ? [had] : []
  const own = await git(
    ['rev-list', '--count', 'HEAD', '--branches', '--glob=refs/stash', '--not', '--remotes', ...not],
    sub
  )
  return own.code !== 0 || own.out.trim() !== '0'
}

/** Whether anything was written in a worktree since `tip` was merged from it. When in doubt, yes. */
export async function changedSince(wtPath: string, tip: string): Promise<boolean> {
  const [st, head, inside] = await Promise.all([
    git(STATUS, wtPath),
    git(['rev-parse', 'HEAD'], wtPath),
    strandedRepos(wtPath)
  ])
  return (
    st.code !== 0 || !!st.out.trim() || head.out.trim() !== tip || !inside || inside.length > 0
  )
}

/** Where unsaved work set aside for a Keep is held until it is back in place. */
const KEEP_BACKUP_REF = 'refs/superagent/keep-backup'

/** The paths `git status --porcelain` names: a rename's new name, not its old. */
export function statusPaths(porcelain: string): Set<string> {
  const out = new Set<string>()
  for (const line of porcelain.split('\n')) {
    if (line.length < 4) continue
    let p = line.slice(3)
    const arrow = p.indexOf(' -> ')
    if (arrow !== -1) p = p.slice(arrow + 4)
    if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1)
    out.add(p.replace(/\/$/, ''))
  }
  return out
}

export type MergeResult =
  /** `tip`: the commit of the worktree that was merged; what is newer than it was not. */
  | { ok: true; committed: boolean; tip?: string }
  | {
      ok: false
      /** 'nested': a repo inside the copy (strandedRepos). 'late': it landed, and then more was written. */
      reason: 'not-worktree' | 'base-dirty' | 'nothing' | 'conflict' | 'error' | 'nested' | 'late'
      detail?: string
      tip?: string
    }

/**
 * Fold a worktree chat's work back into the project: commit whatever the agent
 * left in the worktree and squash it into ONE commit on the project's current
 * branch. The worktree and its branch stay: only removeCopy (chat-copy.ts) takes
 * a folder away.
 * Every failure mode leaves the repo exactly as it was — a half-merged tree is
 * worse than no button.
 *
 * `dryRun` goes as far as knowing whether it WOULD land — the same commit of
 * loose edits, the same checks, the merge worked out without being written
 * anywhere — and stops. A chat with a copy of several repos asks every one of
 * them first, so that it never lands in two and then fails in the third.
 */
export async function mergeWorktree(
  projectPath: string,
  wtPath: string,
  message: string,
  opts: { dryRun?: boolean } = {}
): Promise<MergeResult> {
  type R = MergeResult

  // The branch checked out IN the worktree is what we merge.
  const head = await git(['rev-parse', '--abbrev-ref', 'HEAD'], wtPath)
  const branch = head.out.trim()
  if (head.code !== 0 || !branch || branch === 'HEAD') {
    return { ok: false, reason: 'not-worktree', detail: head.out.trim() } as R
  }

  // Before anything is committed: a repo inside this one would be kept as a pointer and lost.
  const inside = await strandedRepos(wtPath)
  if (!inside) return { ok: false, reason: 'error', detail: 'git could not list its files.' } as R
  if (inside.length) return { ok: false, reason: 'nested', detail: inside.join(', ') } as R

  // Commit anything the agent left uncommitted in the worktree, so the
  // squash actually captures it.
  const wtStatus = await git(STATUS, wtPath)
  if (wtStatus.out.trim()) {
    await git(['add', '-A'], wtPath)
    const c = await git(['commit', '-m', message || 'Worktree changes'], wtPath)
    if (c.code !== 0) return { ok: false, reason: 'error', detail: c.out.trim() } as R
  }

  // From here on this commit is what is kept, not whatever the branch has moved on to.
  const tipOf = await git(['rev-parse', 'HEAD'], wtPath)
  if (tipOf.code !== 0) return { ok: false, reason: 'error', detail: tipOf.out.trim() } as R
  const tip = tipOf.out.trim()

  // Land on the branch this chat WAS CUT FROM (recorded at creation), not
  // whatever the project folder happens to be on today — if the user has
  // switched branches since, the chat's work still goes home.
  const recordedBase = await readWorktreeBase(wtPath)
  const projHead = await git(['symbolic-ref', '--short', 'HEAD'], projectPath)
  const projBranch = projHead.code === 0 ? projHead.out.trim() : ''
  const base = recordedBase ?? projBranch

  // Nothing to bring over (branch identical to base) → say so, don't make an
  // empty commit.
  const ahead = await git(['rev-list', '--count', `${base}..${tip}`], projectPath)
  if (ahead.code === 0 && ahead.out.trim() === '0') {
    return { ok: false, reason: 'nothing', tip } as R
  }

  /**
   * The merge, worked out without touching any working tree. Its tree, or why
   * there isn't one: a clash, or a result no different from the base — which
   * is what a branch looks like once its work has already been squashed in.
   */
  const mergedTree = async (
    onto: string
  ): Promise<
    { tree: string } | { reason: 'conflict' | 'nothing' | 'unknown'; detail?: string }
  > => {
    const mt = await git(['merge-tree', '--write-tree', onto, tip], projectPath)
    if (mt.code === 1) return { reason: 'conflict', detail: mt.out.trim().slice(0, 300) }
    // A git too old for --write-tree, or anything else unexpected: no verdict.
    if (mt.code !== 0) return { reason: 'unknown', detail: mt.out.trim().slice(0, 300) }
    const tree = mt.out.trim().split('\n')[0]
    const was = await git(['rev-parse', `${onto}^{tree}`], projectPath)
    if (was.code === 0 && was.out.trim() === tree) return { reason: 'nothing' }
    return { tree }
  }

  // The base is NOT what the project folder has checked out: merge with
  // plumbing (merge-tree → commit-tree → update-ref), which never touches
  // any working tree — the user's checkout stays exactly as it is.
  if (base && projBranch !== base) {
    const baseSha = await git(['rev-parse', '--verify', `refs/heads/${base}`], projectPath)
    if (baseSha.code !== 0) {
      return { ok: false, reason: 'error', detail: `base branch ${base} is gone` } as R
    }
    const mt = await mergedTree(base)
    if (!('tree' in mt)) {
      return {
        ok: false,
        reason: mt.reason === 'unknown' ? 'conflict' : mt.reason,
        detail: mt.detail,
        tip
      } as R
    }
    if (opts.dryRun) return { ok: true, committed: false, tip } as R
    const commit = await git(
      ['commit-tree', mt.tree, '-p', baseSha.out.trim(), '-m', message || `Merge ${branch}`],
      projectPath
    )
    if (commit.code !== 0) {
      return { ok: false, reason: 'error', detail: commit.out.trim() } as R
    }
    const upd = await git(
      ['update-ref', `refs/heads/${base}`, commit.out.trim(), baseSha.out.trim()],
      projectPath
    )
    if (upd.code !== 0) return { ok: false, reason: 'error', detail: upd.out.trim() } as R
    return { ok: true, committed: true, tip } as R
  }

  // Base IS the checked-out branch: merge into the working tree as before —
  // the user sees the change appear in their folder. Work in progress there
  // never stops a Keep by being there (it used to: "save or discard them
  // first"), and is never lost to one:
  //  - edits to files this chat did not touch are simply left where they are;
  //    git does not overwrite an uncommitted file, and the merge goes round;
  //  - edits to a file this chat also changed, or anything staged, are set
  //    aside for the merge and put back on top of it, the way `git pull
  //    --autostash` does. If they do not go back cleanly the whole Keep is
  //    undone and the folder is exactly as it was, with the file named.
  // The one thing still refused outright is an untracked file where the chat
  // adds one of the same name: there is no merging a file git has never seen.
  const baseStatus = await git(['status', '--porcelain'], projectPath)
  const origHead = (await git(['rev-parse', 'HEAD'], projectPath)).out.trim()
  let setAside = ''
  let overlap: string[] = []
  if (baseStatus.out.trim()) {
    const dirty = statusPaths(baseStatus.out)
    const untracked = statusPaths(
      baseStatus.out
        .split('\n')
        .filter((l) => l.startsWith('??'))
        .join('\n')
    )
    const changed = await git(['diff', '--name-only', `${base}...${tip}`], projectPath)
    overlap = changed.out
      .split('\n')
      .map((f) => f.trim())
      .filter((f) => f && dirty.has(f))
    const blocked = overlap.filter((f) => untracked.has(f))
    if (blocked.length) return { ok: false, reason: 'base-dirty', detail: blocked.join(', ') } as R
    const staged = (await git(['diff', '--cached', '--quiet'], projectPath)).code !== 0
    if ((overlap.length || staged) && !opts.dryRun) {
      // A commit of the unsaved work that touches neither the folder nor the
      // stash list (other chats share that list), kept under a ref of its own
      // until it is safely back, so nothing here can ever be collected.
      const made = await git(['stash', 'create', 'Superagent: set aside for Keep'], projectPath)
      setAside = made.code === 0 ? made.out.trim() : ''
      if (!setAside) return { ok: false, reason: 'base-dirty', detail: overlap.join(', ') } as R
      await git(['update-ref', KEEP_BACKUP_REF, setAside], projectPath)
      const cleared = await git(['reset', '--hard', 'HEAD'], projectPath)
      if (cleared.code !== 0) {
        await git(['stash', 'apply', '--index', setAside], projectPath)
        return { ok: false, reason: 'error', detail: cleared.out.trim() } as R
      }
    }
  }
  // Undo a merge that did not go through. With work set aside: back to where
  // the folder was, and the work put back, which cannot clash with the commit
  // it was made on. Without: `reset --merge` puts back what the merge touched
  // and leaves the unsaved edits to other files alone.
  const undo = async (): Promise<void> => {
    if (setAside) {
      await git(['reset', '--hard', origHead], projectPath)
      await git(['stash', 'apply', '--index', setAside], projectPath)
      return
    }
    const r = await git(['reset', '--merge'], projectPath)
    if (r.code !== 0) await git(['reset', '--hard', 'HEAD'], projectPath)
  }

  if (opts.dryRun) {
    // The squash below is the real test, but it writes to the user's checkout.
    // The same question, asked of the object store instead. No verdict (an old
    // git) passes: the squash itself still refuses cleanly.
    const mt = await mergedTree('HEAD')
    if (!('tree' in mt) && mt.reason !== 'unknown') {
      return { ok: false, reason: mt.reason, detail: mt.detail, tip } as R
    }
    return { ok: true, committed: false, tip } as R
  }

  // The squash: stages the branch's net change onto the base without a merge
  // commit. On conflict, undo cleanly (base was verified clean above) and
  // leave everything — including the worktree — untouched to resolve by hand.
  const sq = await git(['merge', '--squash', tip], projectPath)
  if (sq.code !== 0) {
    await undo()
    return { ok: false, reason: 'conflict', detail: sq.out.trim().slice(0, 300) } as R
  }
  const commit = await git(['commit', '-m', message || `Merge ${branch}`], projectPath)
  if (commit.code !== 0) {
    // Tell "empty squash, nothing to commit" apart from a real commit failure
    // (a failing pre-commit hook, GPG signing) that DID have changes staged —
    // otherwise a hook rejection reads as the misleading "nothing to merge".
    // `diff --cached --quiet` exits non-zero when there ARE staged changes.
    const hadStaged = (await git(['diff', '--cached', '--quiet'], projectPath)).code !== 0
    await undo()
    return hadStaged
      ? ({ ok: false, reason: 'error', detail: commit.out.trim() } as R)
      : ({ ok: false, reason: 'nothing', detail: commit.out.trim(), tip } as R)
  }

  // The unsaved work goes back on top of what was kept. If it does not fit
  // (the same lines, changed both ways), the Keep is taken back whole: the
  // folder as it was, the chat's copy untouched, and the file named.
  if (setAside) {
    const back = await git(['stash', 'apply', '--index', setAside], projectPath)
    if (back.code !== 0) {
      await undo()
      return { ok: false, reason: 'base-dirty', detail: overlap.join(', ') } as R
    }
    await git(['update-ref', '-d', KEEP_BACKUP_REF], projectPath)
  }

  return { ok: true, committed: true, tip } as R
}

/**
 * Where an image the agent named in a reply lives on disk: an absolute path, a
 * file:// URL, one under ~, or one relative to the chat's folder. Null for
 * anything that is not a local file (a web address is the window's to load).
 */
export function localImagePath(given: string, base?: string): string | null {
  let p = given.trim()
  if (!p || /^(https?|data|blob):/i.test(p)) return null
  if (/^file:\/\//i.test(p)) {
    try {
      p = decodeURIComponent(new URL(p).pathname)
    } catch {
      return null
    }
  } else {
    try {
      p = decodeURIComponent(p)
    } catch {
      // a literal % in a file name: use it as written
    }
  }
  if (p === '~' || p.startsWith('~/')) p = join(homedir(), p.slice(1))
  if (p.startsWith('/')) return p
  return base ? resolve(base, p) : null
}

/**
 * Where a picture the phone asks for lives, when it is one the agent put in a
 * reply but it is not in the chat's folder.
 *
 * The phone reads files through the project (resolveInside), which is right
 * for the Files screen and wrong for a reply: a screenshot is saved in a temp
 * folder far more often than in the repo, so on the phone the picture the
 * agent had just "shown" was a grey label with a file name. The window never
 * had the limit (files:thumbnail). The phone gets the same picture, and only
 * that: a path counts when a reply in this very chat names it as a link or
 * image target, so the phone still cannot ask for a file by guessing its path.
 */
export function replyImagePath(
  given: string,
  base: string | undefined,
  said: (text: string) => boolean
): string | null {
  const abs = localImagePath(given, base)
  if (!abs || !IMAGE_EXTS.has(extname(abs).toLowerCase())) return null
  // As written, in angle brackets (a path with spaces), or as the file:// URL
  // the phone has already turned into a path.
  const named = [`](${given}`, `](<${given}`, `](file://${given}`].some(said)
  return named ? abs : null
}

/**
 * Keep a copy of every picture a reply names, now, while its file is there.
 *
 * Copies used to be made the first time a window drew the picture, so a reply
 * nobody opened before the agent's worktree was cleaned up (or its
 * `.superagent/` folder swept) kept only a path to nothing. Called for every
 * assistant message as it is recorded, whoever is looking. The copy is a
 * downscaled JPEG in the app's data folder, outside every project and
 * worktree; files:thumbnail and the phone's files.read use it once the file
 * has gone. Returns how many copies it made or refreshed.
 */
export async function keepReplyImages(text: string, base: string | undefined): Promise<number> {
  if (!text.includes('](')) return 0
  // All at once: each file is cloned right away, the conversions then take turns.
  const made = await Promise.all(replyImageTargets(text).map((t) => keepReplyImage(t, base)))
  return made.filter(Boolean).length
}

/** The pictures an incognito chat's reply names are shown from their files; no copy of them is kept. */
export function hideReplyImages(text: string, base: string | undefined): void {
  for (const t of replyImageTargets(text)) {
    const path = localImagePath(t, base)
    if (path) neverKeepShown(path)
  }
}

async function keepReplyImage(target: string, base: string | undefined): Promise<boolean> {
  try {
    const path = localImagePath(target, base)
    // An ordinary chat shows it too: kept like any other.
    if (path) mayKeepShown(path)
    const ext = path ? extname(path).toLowerCase() : ''
    // What nativeImage reads; the others (gif, webp…) never had a copy.
    if (!path || !['.png', '.jpg', '.jpeg'].includes(ext)) return false
    const stat = await fsp.stat(path)
    if (stat.size > 40_000_000 || freshKeptShownImage(path, stat.mtimeMs)) return false
    if (await keepShownImageAside(path, stat.mtimeMs)) return true
    const img = nativeImage.createFromPath(path)
    if (img.isEmpty()) return false
    const { width } = img.getSize()
    keepShownImage(path, stat.mtimeMs, () =>
      (width > KEPT_WIDTH ? img.resize({ width: KEPT_WIDTH }) : img).toJPEG(82)
    )
    return true
  } catch {
    // Named but never made, or unreadable: nothing to keep.
    return false
  }
}

/**
 * The file a phone's files.read names: one in the project, or a picture from
 * one of this chat's replies wherever it is on the Mac (`said` tells whether a
 * reply named it, see replyImagePath). When that picture's file has gone (its
 * agent's worktree cleaned up, /tmp emptied), the copy kept when the reply was
 * recorded stands in for it (keepReplyImages): the phone shows what the window
 * shows.
 */
export function phoneFilePath(
  root: string,
  path: string,
  said?: (text: string) => boolean
): string | null {
  const inside = resolveInside(root, path)
  if (inside && existsSync(inside)) return inside
  if (!said) return inside
  const named = replyImagePath(path, root, said)
  if (!named) return inside
  return existsSync(named) ? named : (keptShownImage(named) ?? named)
}

/** `git worktree list` for the window: one run per project at a time (coalesce.ts). */
const worktreesShared = coalesce(listWorktrees)

export function registerFilesIpc(): void {
  setBackgroundCountProbe(countBackgroundTasks)
  setShownImagesRoot(app.getPath('userData'))
  ipcMain.on('bg:sync', (_e, chatId: string, tasks: Omit<PublishedBackgroundTask, 'chatId'>[]) => {
    backgroundTasks.set(
      chatId,
      tasks.map((task) => ({ ...task, chatId }))
    )
  })
  // Background shells write their output to a file, and the Bash result says
  // where. Reading it directly means the strip can show what a job is doing
  // live, instead of waiting for the agent to poll it.
  ipcMain.handle('bg:tail', (_e, path: string, maxBytes = 8000) => {
    try {
      if (!path.endsWith('.output')) return null
      const { size } = statSync(path)
      const start = Math.max(0, size - maxBytes)
      const fd = openSync(path, 'r')
      try {
        const buf = Buffer.alloc(Math.min(size, maxBytes))
        readSync(fd, buf, 0, buf.length, start)
        return buf.toString('utf8')
      } finally {
        closeSync(fd)
      }
    } catch {
      return null
    }
  })

  ipcMain.handle('files:list', (_e, root: string) => listProjectFilesShared(root))
  ipcMain.handle('files:complete', (_e, prefix: string) => completePath(prefix))
  // Finder drops onto the file tree: copy into the project (folders included),
  // renaming on collision rather than overwriting someone's work.
  /**
   * Every worktree git knows about, straight from `git worktree list` — the
   * main folder first, then each extra checkout. The app used to know only the
   * worktrees it had recorded against a chat, so one made by hand, or one whose
   * chat was deleted, was invisible and could never be reached or cleaned up.
   * Git is the source of truth; ask it rather than keeping a second list.
   */
  ipcMain.handle('worktree:list', (_e, projectPath: string) => worktreesShared(String(projectPath)))
  ipcMain.handle('worktree:cleanable', (_e, projectPath: string) =>
    cleanableWorktrees(String(projectPath))
  )
  // Local branches, with the current one flagged and any already checked out in a
  // worktree marked (git won't check the same branch out twice). Powers the
  // branch picker + the toolbar switcher.
  ipcMain.handle('git:branches', (_e, cwd: string) => gitBranches(cwd))
  // Switch the checkout to another branch. Fails cleanly if the tree is dirty or
  // the branch is checked out in a worktree — git returns non-zero and we surface it.
  ipcMain.handle('git:checkout', (_e, cwd: string, branch: string) => gitCheckout(cwd, branch))
  ipcMain.handle('files:import', (_e, destDir: string, sources: string[]) => {
    const imported: string[] = []
    for (const src of sources) {
      try {
        const ext = extname(src)
        const stem = basename(src, ext)
        let target = join(destDir, basename(src))
        for (let n = 2; existsSync(target); n++) target = join(destDir, `${stem} ${n}${ext}`)
        cpSync(src, target, { recursive: true })
        imported.push(target)
      } catch (err) {
        console.error('[files] import failed:', src, err)
      }
    }
    return imported
  })
  // Fallback for types the in-app browser can't render (.docx, .xlsx, …).
  /**
   * A thumbnail for a desktop icon, as a data URI.
   *
   * The renderer is served over http in development, so it cannot load a
   * file:// image at all — main reads it instead, and downscales it here so a
   * desk full of screenshots costs a few KB rather than a few MB.
   */
  ipcMain.handle('files:thumb', (_e, path: string) => tinyThumbnail(path))

  ipcMain.handle('files:openExternal', (_e, path: string) => shell.openPath(path))
  // What a chip beside a chat shows. A chat's copy of a folder of repos is not
  // a repo itself, but its repos share one branch, and that is the one meant.
  // '' for a chat's copy of a folder of repos that has changed none of them:
  // the copy is there, and on no branch. null stays "there is nothing here",
  // which the sidebar reads as a copy that has gone.
  ipcMain.handle(
    'git:branch',
    (_e, cwd: string) =>
      gitBranch(cwd) ?? repoSetBranch(cwd) ?? (isRepoSet(cwd) && existsSync(cwd) ? '' : null)
  )
  ipcMain.handle('git:aheadBehind', (_e, cwd: string) => gitAheadBehind(cwd))
  ipcMain.handle('git:subrepos', (_e, root: string) => gitSubrepos(root))
  // Read a text file for the in-app viewer/editor. Returns null if it's missing,
  // too large, or not decodable as UTF-8 text (so the caller can fall back to the OS).
  ipcMain.handle('files:read', (_e, path: string): string | null =>
    readTextFile(path, MAX_VIEW_BYTES)
  )
  /**
   * A picture small enough to sit in the transcript.
   *
   * The chat is HTML and the file viewer is a native pane loading file://, so
   * the window cannot simply point an <img> at a path on disk. A screenshot
   * the agent hands over is the answer to the question you asked, though —
   * it belongs in the conversation, not only in a pane beside it.
   */
  ipcMain.handle(
    'files:thumbnail',
    async (_e, given: string, opts?: { base?: string; width?: number; look?: boolean }): Promise<Thumbnail | { size: { w: number; h: number } }> => {
      try {
        const path = localImagePath(given, opts?.base)
        if (!path || !IMAGE_EXTS.has(extname(path).toLowerCase())) return null
        // Only whether it (or a kept copy) is still there and how large it is: nothing is decoded.
        if (opts?.look) {
          const seen = await lookAtPicture(path)
          const kept = seen && 'missing' in seen ? keptShownImage(path) : null
          return kept ? await lookAtPicture(kept) : seen
        }
        const max = Math.min(Math.max(opts?.width ?? 900, 200), 2400)
        return await pictureThumbnail(path, max)
      } catch {
        return null
      }
    }
  )
  // The bytes of a PDF for the in-app viewer (a modal over the chat). Refuses
  // what is not a PDF or is absurdly large rather than handing it to the viewer.
  ipcMain.handle(
    'files:readPdf',
    async (
      _e,
      given: string,
      base?: string
    ): Promise<
      | { ok: true; url: string; name: string }
      | { ok: false; reason: 'missing' | 'invalid' | 'too-big' }
    > => {
      try {
        const abs = localImagePath(given, base)
        if (!abs) return { ok: false, reason: 'missing' }
        const st = statSync(abs)
        if (!st.isFile()) return { ok: false, reason: 'missing' }
        if (st.size > PDF_VIEW_MAX_BYTES) return { ok: false, reason: 'too-big' }
        if (st.size === 0 || !(await looksLikePdf(abs))) return { ok: false, reason: 'invalid' }
        return { ok: true, url: pdfViewUrl(abs), name: basename(abs) }
      } catch {
        return { ok: false, reason: 'missing' }
      }
    }
  )
  // A PDF a reply points at: its first page, page count and size for the chat
  // card. `missing` when nothing is there; `invalid` when it is not a PDF.
  ipcMain.handle(
    'files:pdfInfo',
    async (
      _e,
      given: string,
      base?: string
    ): Promise<({ abs: string } & WirePdfInfo) | { missing: true }> => {
      const abs = localImagePath(given, base)
      if (!abs) return { missing: true }
      const info = await pdfInfo(abs, abs)
      return info ? { abs, ...info } : { missing: true }
    }
  )
  // Save edits from the in-app editor. Returns true on success.
  ipcMain.handle('files:write', (_e, path: string, content: string): boolean => {
    try {
      writeFileSync(path, content, 'utf8')
      return true
    } catch {
      return false
    }
  })
}
