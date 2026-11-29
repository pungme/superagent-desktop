import { app, ipcMain } from 'electron'
import { join } from 'path'
import { agentFoldersBytes, markAgentHolder } from './agent-folders'
import { superagentCpu } from './governor'
import { gitSpawnCount } from './session-git'
import { getTree } from './store'
import { resourceGrowth, type ResourceSample } from '../shared/resource-growth'

/**
 * What Superagent costs, where the person can see it (Settings → Advanced: "Superagent is using X%
 * CPU, Y GB for agent folders"), and a warning in development when timers or watchers keep growing
 * (a leak there is how an app ends up using a core while doing nothing).
 */
const projectPaths = (): string[] =>
  getTree()
    .flatMap((g) => g.workspaces)
    .map((w) => w.path)
    .filter((p): p is string => typeof p === 'string' && p.length > 0)

export function registerPerfIpc(): void {
  ipcMain.handle('perf:usage', async (_e, opts?: { folders?: boolean }) => ({
    cpu: superagentCpu(),
    gitPerMinute: gitRate(),
    folderBytes: opts?.folders ? await foldersWithin(FOLDERS_WAIT_MS) : null
  }))
  // Copies made before this build: their folders get the same exclusions, once, a minute in.
  setTimeout(() => {
    try {
      for (const p of projectPaths()) markAgentHolder(join(p, '.worktrees'))
    } catch {
      // the store is gone (quitting)
    }
  }, 60_000).unref()
  if (!app.isPackaged && !process.env.VITEST) watchResources()
}

/** Settings never waits longer than this for du; the size keeps being measured and is cached. */
export const FOLDERS_WAIT_MS = 20_000

/** The agent folders' size, or null (unknown) if du is not done in time or fails. Never throws. */
export function foldersWithin(
  ms: number,
  measure = (): Promise<number> => agentFoldersBytes(projectPaths())
): Promise<number | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms)
    let p: Promise<number>
    try {
      p = measure()
    } catch {
      clearTimeout(t)
      return resolve(null)
    }
    p.then(
      (n) => {
        clearTimeout(t)
        resolve(n)
      },
      () => {
        clearTimeout(t)
        resolve(null)
      }
    )
  })
}

let lastGit = { at: Date.now(), n: 0 }
function gitRate(): number {
  const now = Date.now()
  const n = gitSpawnCount()
  const per = ((n - lastGit.n) / Math.max(1, now - lastGit.at)) * 60_000
  lastGit = { at: now, n }
  return Math.round(per)
}

function sample(): ResourceSample {
  const info =
    (
      process as unknown as { getActiveResourcesInfo?: () => string[] }
    ).getActiveResourcesInfo?.() ?? []
  const s: ResourceSample = { timers: 0, watchers: 0, children: 0 }
  for (const k of info) {
    if (k === 'Timeout') s.timers++
    else if (k === 'FSEventWrap' || k === 'StatWatcher') s.watchers++
    else if (k === 'ProcessWrap') s.children++
  }
  return s
}

function watchResources(): void {
  const seen: ResourceSample[] = []
  setInterval(() => {
    seen.push(sample())
    if (seen.length > 10) seen.shift()
    const warn = resourceGrowth(seen)
    if (warn) console.warn(`[perf] ${warn}`)
  }, 60_000).unref()
}
