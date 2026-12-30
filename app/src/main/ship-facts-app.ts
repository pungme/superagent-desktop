/**
 * What Superagent itself knows about a project before a check begins: which kind of app it is and what
 * changed since its last release. Read-only, from git and file names; nothing of the project runs.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isBookkeeping } from '../shared/release-overview'
import type { ShipKind } from '../shared/ship-check'
import { execGit } from './git-read'
import { readRepoUnreleased } from './release-overview'
import { projectRepos } from './ship-facts'

export interface AppFacts {
  project: string
  /** The folder of the app itself, inside the project when that holds several. */
  at: string
  kind: ShipKind
  git: boolean
  since: string
  count: number
  /** Newest first, as the commits say it. */
  subjects: string[]
}

const git = (cwd: string, args: string[]): Promise<string | null> =>
  new Promise((done) =>
    execGit('git', ['-C', cwd, ...args], { timeout: 8000, maxBuffer: 2 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }, (e, out) => done(e ? null : out))
  )
const names = (dir: string): string[] => {
  try {
    return readdirSync(dir).slice(0, 2000)
  } catch {
    return []
  }
}
/** Small files of the project's own, never through a link. */
function text(file: string): string {
  try {
    const s = lstatSync(file)
    return s.isFile() && s.size < 8 << 20 ? readFileSync(file, 'utf8') : ''
  } catch {
    return ''
  }
}

/** Which kind of app a folder holds; undefined when it holds none. */
export function kindOf(dir: string): ShipKind | undefined {
  const all = names(dir)
  if (all.includes('package.json')) {
    let p: { scripts?: Record<string, unknown>; dependencies?: object; devDependencies?: object } = {}
    try {
      p = JSON.parse(text(join(dir, 'package.json'))) ?? {}
    } catch {
      // Not readable: judged by its other files.
    }
    const deps = { ...p.dependencies, ...p.devDependencies }
    if ('electron' in deps || '@tauri-apps/cli' in deps) return 'mac'
    if ('expo' in deps || 'react-native' in deps) return 'iphone'
    if (p.scripts && ['dev', 'start', 'serve', 'preview'].some((s) => s in p.scripts!)) return 'web'
  }
  const xcode = all.find((n) => n.endsWith('.xcodeproj'))
  if (xcode || all.includes('project.yml')) {
    const words = text(xcode ? join(dir, xcode, 'project.pbxproj') : join(dir, 'project.yml'))
    if (/IPHONEOS_DEPLOYMENT_TARGET|iphoneos|platform:\s*iOS/i.test(words)) return 'iphone'
    if (/MACOSX_DEPLOYMENT_TARGET|macosx|platform:\s*macOS/i.test(words)) return 'mac'
  }
  if (all.includes('index.html') || (all.includes('public') && existsSync(join(dir, 'public', 'index.html')))) return 'web'
  return undefined
}

const SKIP = /^(\.|node_modules$|Pods$|build$|dist$|out$|vendor$|docs?$|tests?$|e2e$|fixtures$|examples?$)/
/** The app in a repository: at its top, or one folder down. */
function appIn(repo: string): { at: string; kind: ShipKind } | undefined {
  const top = kindOf(repo)
  if (top) return { at: repo, kind: top }
  for (const n of names(repo).filter((n) => !SKIP.test(n)).sort()) {
    const at = join(repo, n)
    try {
      if (!lstatSync(at).isDirectory()) continue
    } catch {
      continue
    }
    const kind = kindOf(at)
    if (kind) return { at, kind }
  }
  return undefined
}

async function sinceRelease(repo: string): Promise<{ since: string; count: number; subjects: string[] }> {
  const r = await readRepoUnreleased(repo, basename(repo))
  if (r) return { since: r.since, count: r.count, subjects: r.subjects }
  // No main branch by a name we know, or no release yet: the branch that is checked out.
  const tag = (await git(repo, ['describe', '--tags', '--abbrev=0', '--match', '*[0-9].[0-9]*']))?.trim()
  const out = (await git(repo, ['log', '--no-merges', '--format=%s', '-n', '5000', tag ? `${tag}..HEAD` : 'HEAD', '--'])) ?? ''
  const subjects = out.split('\n').filter((s) => s.trim() && !isBookkeeping(s))
  return { since: tag ? tag.replace(/^v/, '') : '', count: subjects.length, subjects }
}

/** A release as a person calls it: without the commit it was built from, or the folder its tag is named after. */
const called = (since: string): string => since.replace(/ \([0-9a-f]{7,40}\)$/, '').replace(/^TestFlight build of (?=\d)/, '').replace(/^.*\/v?(?=\d)/, '')

async function changesIn(repo: string): ReturnType<typeof sinceRelease> {
  const r = await sinceRelease(repo)
  return { ...r, since: called(r.since) }
}

/** Every app in a project folder, the one worked on last first. */
export async function readAppFacts(path: string): Promise<AppFacts[]> {
  const project = basename(path)
  const repos = projectRepos(path)
  if (!repos.length) {
    const a = appIn(path)
    return [{ project, at: a?.at ?? path, kind: a?.kind ?? 'other', git: false, since: '', count: 0, subjects: [] }]
  }
  const all = await Promise.all(
    repos.slice(0, 12).map(async (repo) => {
      const a = appIn(repo)
      const at = Number((await git(repo, ['log', '-1', '--format=%ct']))?.trim() || 0)
      const named = repo === path ? project : `${project}: ${basename(repo)}`
      return { when: at, app: !!a, facts: { project: named, at: a?.at ?? repo, kind: a?.kind ?? 'other', git: true, ...(await changesIn(repo)) } as AppFacts }
    })
  )
  return all.sort((a, b) => Number(b.app) - Number(a.app) || b.when - a.when).map((x) => x.facts)
}

/** Read again after five minutes, or when the folder's git has moved on. */
const kept = new Map<string, { at: number; head: number; facts: Promise<AppFacts[]> }>()
export function appFacts(path: string, now = Date.now()): Promise<AppFacts[]> {
  let head = 0
  try {
    head = statSync(join(path, '.git', 'logs', 'HEAD')).mtimeMs
  } catch {
    // Several repositories, a worktree, or none.
  }
  const have = kept.get(path)
  if (have && have.head === head && now - have.at < 5 * 60_000) return have.facts
  const facts = readAppFacts(path)
  kept.set(path, { at: now, head, facts })
  facts.catch(() => kept.delete(path))
  return facts
}
