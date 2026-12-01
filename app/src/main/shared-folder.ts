import { execFile } from 'child_process'
import { createReadStream, existsSync, lstatSync, readdirSync, statSync } from 'fs'
import { homedir } from 'os'
import { join, resolve } from 'path'
import { createInterface } from 'readline'
import { trackChild } from './cleanup-children'
import type { DirtyFile, SharedSnapshot } from '../shared/conductor-bulk-delete'

/**
 * The project's own checkout, as seen by an agent that has no folder of its own (a read-only agent
 * starts in it and gets a copy only when it writes, lazy-copy.ts). Reading only: git runs with
 * GIT_OPTIONAL_LOCKS=0 so a `git status` never rewrites the index, and nothing here changes a file.
 * No Electron, so unit tests run it on scratch repos.
 */

const GIT_TIMEOUT = 20_000

function git(cwd: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((res) =>
    trackChild(
      execFile(
        'git',
        ['-C', cwd, ...args],
        {
          encoding: 'utf8',
          timeout: GIT_TIMEOUT,
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
        },
        (err, out) => {
          const code = err ? (typeof err.code === 'number' ? err.code : null) : 0
          res({ code, out: out ?? '' })
        }
      )
    )
  )
}

/** The project's checkouts: the folder itself when it is a repo, else each repo directly in it. */
export function sharedCheckouts(projectPath: string): string[] {
  const root = resolve(projectPath)
  if (existsSync(join(root, '.git'))) return [root]
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
      .map((e) => join(root, e.name))
      .filter((p) => {
        try {
          return lstatSync(join(p, '.git')).isDirectory()
        } catch {
          return false
        }
      })
      .sort()
  } catch {
    return []
  }
}

/** `git status --porcelain -z` → the paths it names (the new name of a rename). */
export function parsePorcelainZ(out: string): string[] {
  const parts = out.split('\0')
  const paths: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (e.length < 4) continue
    const xy = e.slice(0, 2)
    paths.push(e.slice(3))
    // A rename or copy is followed by its old name.
    if (xy[0] === 'R' || xy[0] === 'C') i++
  }
  return paths
}

const mtimeOf = (p: string): number | null => {
  try {
    return Math.round(statSync(p).mtimeMs)
  } catch {
    return null
  }
}

/**
 * The uncommitted files of the project's checkouts, absolute, with their mtimes. Untracked folders
 * are one entry (git's own collapsing). null when git could not say for some checkout.
 */
export async function checkoutDirt(projectPath: string): Promise<DirtyFile[] | null> {
  const out: DirtyFile[] = []
  for (const co of sharedCheckouts(projectPath)) {
    const r = await git(co, ['status', '--porcelain', '-z'])
    if (r.code !== 0) return null
    for (const p of parsePorcelainZ(r.out)) {
      const abs = join(co, p)
      out.push({ path: abs.replace(/\/+$/, ''), mtime: mtimeOf(abs) })
    }
  }
  return out
}

/** What the shared folder holds uncommitted right now, for an agent about to start in it. */
export async function takeSharedSnapshot(
  projectPath: string,
  now = Date.now()
): Promise<SharedSnapshot | null> {
  const dirt = await checkoutDirt(projectPath)
  if (!dirt) return null
  const files: Record<string, number | null> = {}
  for (const f of dirt) files[f.path] = f.mtime
  return { at: now, files }
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/** Claude Code's session logs for these sessions, wherever they are filed. */
function sessionFiles(sessionIds: string[], projectsDir: string): string[] {
  const want = sessionIds.filter((s) => /^[A-Za-z0-9-]+$/.test(s)).map((s) => `${s}.jsonl`)
  if (!want.length) return []
  const out: string[] = []
  try {
    for (const dir of readdirSync(projectsDir)) {
      for (const f of want) {
        const p = join(projectsDir, dir, f)
        if (existsSync(p)) out.push(p)
      }
    }
  } catch {
    // no logs
  }
  return out
}

/**
 * The absolute paths an agent's Edit / Write / MultiEdit / NotebookEdit calls named, read from
 * Claude Code's own session logs. null when no log was found (nothing is known).
 */
export async function claudeEditedPaths(
  sessionIds: string[],
  projectsDir = join(homedir(), '.claude', 'projects')
): Promise<string[] | null> {
  const files = sessionFiles(sessionIds, projectsDir)
  if (!files.length) return null
  const paths = new Set<string>()
  for (const f of files) {
    const rl = createInterface({ input: createReadStream(f, 'utf8'), crlfDelay: Infinity })
    for await (const line of rl) {
      // Cheap filter first: most lines are text and tool results.
      if (!line.includes('"tool_use"') || !/"(Edit|Write|MultiEdit|NotebookEdit)"/.test(line))
        continue
      try {
        const content = JSON.parse(line)?.message?.content
        if (!Array.isArray(content)) continue
        for (const b of content) {
          if (b?.type !== 'tool_use' || !EDIT_TOOLS.has(b.name)) continue
          const p = b.input?.file_path ?? b.input?.notebook_path
          if (typeof p === 'string' && p.startsWith('/')) paths.add(resolve(p))
        }
      } catch {
        // a broken line
      }
    }
  }
  return [...paths]
}
