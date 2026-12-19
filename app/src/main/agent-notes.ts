/**
 * Keeps a Conductor project's instruction files lean (rules and words: shared/agent-notes.ts).
 * On the Conductor's timer: finds CLAUDE.md / AGENTS.md over NOTES_MAX_BYTES at the project's root
 * and one folder down (a folder of repos), prepares the split itself (pure `splitNotes`, checked by
 * `verifySplit`) into the project's `.superagent/agent-notes-split/`, and tells Main once to start a
 * builder that applies it and lands it like any change. A file other people edit too asks the person
 * first. Nothing here writes into a repository.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  LEAN_NOTES_KEY,
  LEAN_OFFERED_PREFIX,
  NOTES_DIR,
  NOTES_MAX_BYTES,
  NOTES_NAMES,
  leanNotesBrief,
  leanNotesNotice,
  notesDue,
  splitNotes,
  verifySplit,
  type FoundNotes,
  type Offered
} from '../shared/agent-notes'

export interface LeanDeps {
  kvGet: (k: string) => string | null | undefined
  kvSet: (k: string, v: string) => void
  /** Says the notice to the project's Main; resolves false when it did not reach it. */
  tellMain: (workspaceId: string, text: string) => Promise<boolean>
  now?: () => number
  /** Whether someone other than this Mac's git user edited the file (default: git log). */
  sharedProbe?: (file: string) => boolean
}

export function leanNotesOn(kvGet: (k: string) => string | null | undefined): boolean {
  try {
    return kvGet(LEAN_NOTES_KEY) !== '0'
  } catch {
    return true
  }
}

const SKIP = new Set(['node_modules', 'Pods', 'build', 'dist', 'out', 'DerivedData'])

/** CLAUDE.md / AGENTS.md at the root and one folder down, with their sizes. */
export function findNotes(root: string): FoundNotes[] {
  const out: FoundNotes[] = []
  const look = (dir: string): void => {
    for (const n of NOTES_NAMES) {
      const p = join(dir, n)
      try {
        const st = statSync(p)
        if (st.isFile()) out.push({ path: p, bytes: st.size })
      } catch {
        // none here
      }
    }
  }
  look(root)
  let kids: string[] = []
  try {
    kids = readdirSync(root)
  } catch {
    return out
  }
  for (const k of kids) {
    if (k.startsWith('.') || SKIP.has(k)) continue
    try {
      if (statSync(join(root, k)).isDirectory()) look(join(root, k))
    } catch {
      // gone
    }
  }
  return out
}

/** Someone other than this Mac's git user committed to the file (the last 300 commits that touched it). */
export function editedByOthers(file: string): boolean {
  try {
    const dir = dirname(file)
    const me = execFileSync('git', ['-C', dir, 'config', 'user.email'], { encoding: 'utf8', timeout: 5000 }).trim().toLowerCase()
    const who = execFileSync('git', ['-C', dir, 'log', '-n', '300', '--format=%ae', '--', file], {
      encoding: 'utf8',
      timeout: 10_000
    })
      .split('\n')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
    // Agents commit as the person; a bot or noreply address of theirs is not a colleague.
    return who.some((a) => a !== me && !/noreply|bot@|\[bot\]/.test(a))
  } catch {
    // Not a repository, or git refused: treat it as shared, so the person is asked.
    return true
  }
}

/** Writes the prepared split under `<root>/.superagent/agent-notes-split/<name>/`; null when it would not help. */
export function prepareSplit(root: string, file: string): { dir: string; after: number; moved: number } | null {
  const old = readFileSync(file, 'utf8')
  // Names already used by an earlier split stay theirs (folders and files alike).
  let taken: string[] = []
  try {
    taken = readdirSync(join(dirname(file), NOTES_DIR)).map((n) => n.replace(/\.md$/i, ''))
  } catch {
    // first split
  }
  const s = splitNotes(old, { taken })
  if (!s || verifySplit(old, s).length) return null
  const after = Buffer.byteLength(s.index, 'utf8')
  if (after > NOTES_MAX_BYTES || after > old.length * 0.6) return null
  const name = relative(root, file).replace(/[\\/]/g, '__').replace(/\.md$/i, '') || 'notes'
  const dir = join(root, '.superagent', 'agent-notes-split', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, file.endsWith('AGENTS.md') ? 'AGENTS.md' : 'CLAUDE.md'), s.index)
  for (const f of s.files) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true })
    writeFileSync(join(dir, f.path), f.text)
  }
  keepOutOfGit(root)
  return { dir, after, moved: s.moved }
}

/** `.superagent/` stays out of git through .git/info/exclude (never the person's .gitignore). */
function keepOutOfGit(root: string): void {
  const ex = join(root, '.git', 'info', 'exclude')
  try {
    if (!existsSync(join(root, '.git', 'info'))) return
    const cur = existsSync(ex) ? readFileSync(ex, 'utf8') : ''
    if (!/^\/?\.superagent\/?$/m.test(cur)) appendFileSync(ex, `${cur.endsWith('\n') || !cur ? '' : '\n'}.superagent/\n`)
  } catch {
    // best effort
  }
}

const offeredOf =
  (kvGet: LeanDeps['kvGet']) =>
  (path: string): Offered | null => {
    try {
      const v = kvGet(LEAN_OFFERED_PREFIX + path)
      return v ? (JSON.parse(v) as Offered) : null
    } catch {
      return null
    }
  }

/** One pass for one Conductor project: at most one file handed over per pass. Returns what it did. */
export async function checkLeanNotes(workspaceId: string, root: string, deps: LeanDeps): Promise<string | null> {
  if (!leanNotesOn(deps.kvGet) || !root || !existsSync(root)) return null
  const now = deps.now?.() ?? Date.now()
  const due = notesDue(findNotes(root), offeredOf(deps.kvGet), now)
  for (const f of due) {
    const mark = (): void => deps.kvSet(LEAN_OFFERED_PREFIX + f.path, JSON.stringify({ bytes: f.bytes, at: now }))
    let prep: ReturnType<typeof prepareSplit> = null
    try {
      prep = prepareSplit(root, f.path)
    } catch {
      prep = null
    }
    // Nothing to gain (no big sections, or the index would stay big): do not ask again until it grows.
    if (!prep) {
      mark()
      continue
    }
    const rel = relative(root, f.path) || f.path
    const shared = (deps.sharedProbe ?? editedByOthers)(f.path)
    const brief = leanNotesBrief({
      rel,
      repoDir: dirname(f.path),
      prepared: prep.dir,
      bytes: f.bytes,
      after: prep.after,
      moved: prep.moved
    })
    const ok = await deps.tellMain(workspaceId, leanNotesNotice({ rel, bytes: f.bytes, shared }, brief))
    if (ok) mark()
    return ok ? `lean-notes ${rel} ${f.bytes}${shared ? ' shared' : ''}` : null
  }
  return null
}
