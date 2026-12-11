/**
 * First-run setup on Windows: if this PC has no Git for Windows (Claude Code needs its
 * bash), download the pinned PortableGit into the app data folder, check its SHA-256,
 * unpack it and use it. No click: it starts when the app does, and the setup screen
 * shows the progress. Offline or failed: the screen says so and "Check again" retries.
 * The installer itself carries no Git, which keeps it small.
 */
import { createHash } from 'crypto'
import { execFile } from 'child_process'
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { findGitBash, getDownloadedGitRoot, setDownloadedGitRoot, useBundledGit } from './git-bash'

export const GIT_TAG = 'v2.56.1.windows.2'
export const GIT_FILE = 'PortableGit-2.56.1.2-64-bit.7z.exe'
export const GIT_SHA256 = '61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391'
export const GIT_URL = `https://github.com/git-for-windows/git/releases/download/${GIT_TAG}/${GIT_FILE}`

export interface GitState {
  state: 'idle' | 'downloading' | 'unpacking' | 'ready' | 'failed'
  percent: number
  error?: string
}
let current: GitState = { state: 'idle', percent: 0 }
let inflight: Promise<GitState> | null = null
const listeners = new Set<(s: GitState) => void>()

export function gitState(): GitState {
  return current
}
export function onGitState(fn: (s: GitState) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
function set(s: GitState): void {
  current = s
  for (const fn of listeners) fn(s)
}

/** The line setup shows for a state: "Downloading Git for Windows… 34%". */
export function gitLine(s: GitState): string {
  if (s.state === 'downloading') return `Downloading Git for Windows… ${s.percent}%`
  if (s.state === 'unpacking') return 'Setting up Git for Windows…'
  if (s.state === 'failed') return s.error ?? 'Git for Windows could not be downloaded.'
  return ''
}

export interface GitDeps {
  fetch: (
    url: string
  ) => Promise<{
    ok: boolean
    status: number
    total: number
    body: AsyncIterable<Uint8Array> | null
  }>
  /** Runs the 7-Zip self-extractor into `dir`. */
  unpack: (exe: string, dir: string) => Promise<void>
  /** Whether the unpacked folder really runs bash. */
  verify: (dir: string) => Promise<boolean>
}

const realDeps: GitDeps = {
  fetch: async (url) => {
    const r = await fetch(url)
    return {
      ok: r.ok,
      status: r.status,
      total: Number(r.headers.get('content-length')) || 0,
      body: r.body as unknown as AsyncIterable<Uint8Array> | null
    }
  },
  unpack: (exe, dir) =>
    new Promise((resolve, reject) =>
      execFile(exe, ['-y', `-o${dir}`], { windowsHide: true, timeout: 300000 }, (e) =>
        e ? reject(e) : resolve()
      )
    ),
  verify: (dir) =>
    new Promise((resolve) =>
      execFile(
        join(dir, 'bin', 'bash.exe'),
        ['-c', 'echo bash-ok'],
        { windowsHide: true, timeout: 30000 },
        (e, out) => resolve(!e && String(out).includes('bash-ok'))
      )
    )
}

/** Download, check, unpack. `dest` is the final folder; nothing half-done is ever left there. */
export async function downloadGit(
  dest: string,
  deps: GitDeps = realDeps,
  sha256 = GIT_SHA256,
  url = GIT_URL
): Promise<void> {
  const work = `${dest}.partial`
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  const exe = join(work, GIT_FILE)
  try {
    set({ state: 'downloading', percent: 0 })
    const res = await deps.fetch(url)
    if (!res.ok || !res.body) throw new Error(`The download answered ${res.status}.`)
    const hash = createHash('sha256')
    const out = createWriteStream(exe)
    let got = 0
    for await (const chunk of res.body) {
      hash.update(chunk)
      got += chunk.length
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', () => r(undefined)))
      if (res.total)
        set({ state: 'downloading', percent: Math.min(99, Math.floor((got / res.total) * 100)) })
    }
    await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())))
    if (hash.digest('hex') !== sha256)
      throw new Error('The download did not match its checksum, so it was thrown away.')
    set({ state: 'unpacking', percent: 100 })
    const tree = join(work, 'git')
    await deps.unpack(exe, tree)
    rmSync(exe, { force: true })
    if (!(await deps.verify(tree))) throw new Error('Git unpacked, but bash does not start.')
    writeFileSync(join(tree, '.superagent-version'), GIT_TAG)
    rmSync(dest, { recursive: true, force: true })
    renameSync(tree, dest)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/**
 * Make sure this PC has a git-bash for Claude Code: a no-op when one is found, otherwise
 * the download (shared: calls while one runs wait for it). Windows only. Never throws.
 */
export function ensureGit(
  resourcesPath: string | undefined = process.resourcesPath,
  deps: GitDeps = realDeps
): Promise<GitState> {
  if (process.platform !== 'win32') return Promise.resolve(current)
  if (findGitBash(process.env, resourcesPath)) {
    useBundledGit(resourcesPath)
    return Promise.resolve(current.state === 'idle' ? { state: 'ready', percent: 100 } : current)
  }
  const dest = getDownloadedGitRoot()
  if (!dest) return Promise.resolve({ state: 'failed', percent: 0, error: 'No place to put Git.' })
  if (inflight) return inflight
  inflight = downloadGit(dest, deps)
    .then(() => {
      useBundledGit(resourcesPath)
      set({ state: 'ready', percent: 100 })
    })
    .catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e)
      const offline = /fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|network/i.test(
        msg + String((e as { cause?: unknown })?.cause ?? '')
      )
      set({
        state: 'failed',
        percent: 0,
        error: offline
          ? 'Git for Windows could not be downloaded: no internet connection. Connect, then choose Check again.'
          : `Git for Windows could not be set up: ${msg} Choose Check again to retry.`
      })
    })
    .then(() => current)
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** Where the download goes: <app data>/git. Call once at start-up with app.getPath('userData'). */
export function initGitDownload(userData: string): void {
  setDownloadedGitRoot(join(userData, 'git'))
  if (!existsSync(userData)) mkdirSync(userData, { recursive: true })
}
