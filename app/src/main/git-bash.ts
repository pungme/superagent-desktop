/**
 * Git for Windows, which Claude Code on Windows needs: it runs every shell command
 * of an agent in git-bash (bash.exe). The Windows installer carries its own copy
 * (PortableGit, unpacked to <resources>/git by scripts/fetch-git-windows.mjs and
 * electron-builder's win.extraResources), so nobody has to install Git first.
 *
 * Order: a bash the person pointed CLAUDE_CODE_GIT_BASH_PATH at, then one inside the
 * app (bundled, or downloaded on first run into the app data folder: git-download.ts),
 * then a Git for Windows already on this PC. Pure apart from `exists`, so it is
 * unit-tested on every OS; it only does anything on Windows.
 */
import { existsSync } from 'fs'
import { win32 } from 'path'
import { joinPath } from './platform-shell'

let downloadedRoot: string | null = null
/** The folder first-run setup downloads Git into (set once at start-up). */
export function setDownloadedGitRoot(root: string | null): void {
  downloadedRoot = root
}
export function getDownloadedGitRoot(): string | null {
  return downloadedRoot
}

/** Folders of a Git that belongs to the app itself, best first. */
export function ownGitRoots(resourcesPath: string | undefined): string[] {
  return [
    ...(resourcesPath ? [bundledGitRoot(resourcesPath)] : []),
    ...(downloadedRoot ? [downloadedRoot] : [])
  ]
}

/** Where a Git bundled in the installer would sit, under the app's resources folder. */
export function bundledGitRoot(resourcesPath: string): string {
  return win32.join(resourcesPath, 'git')
}

/** bash.exe inside a Git for Windows folder: the launcher first, the raw one second. */
export function bashIn(root: string): string[] {
  return [win32.join(root, 'bin', 'bash.exe'), win32.join(root, 'usr', 'bin', 'bash.exe')]
}

/** Git for Windows installed the usual ways, plus the folder `git.exe` is found in on PATH. */
export function installedGitRoots(env: NodeJS.ProcessEnv): string[] {
  const roots: string[] = []
  for (const key of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
    if (env[key]) roots.push(win32.join(env[key]!, 'Git'))
  }
  if (env.LOCALAPPDATA) roots.push(win32.join(env.LOCALAPPDATA, 'Programs', 'Git'))
  for (const dir of (env.Path ?? env.PATH ?? '').split(';').filter(Boolean)) {
    // …\Git\cmd (or …\Git\bin, …\Git\mingw64\bin) holds git.exe: the root is above it.
    const m = /^(.*?)[\\/](?:cmd|bin|mingw64[\\/]bin|ucrt64[\\/]bin)[\\/]?$/i.exec(dir)
    if (m && /git/i.test(m[1])) roots.push(m[1])
  }
  return roots
}

/** The bash.exe Claude Code should use, or null when this PC has no Git for Windows at all. */
export function findGitBash(
  env: NodeJS.ProcessEnv,
  resourcesPath: string | undefined,
  exists: (p: string) => boolean = existsSync
): string | null {
  const own = env.CLAUDE_CODE_GIT_BASH_PATH
  if (own && exists(own)) return own
  const roots = [...ownGitRoots(resourcesPath), ...installedGitRoots(env)]
  for (const root of roots) for (const bash of bashIn(root)) if (exists(bash)) return bash
  return null
}

/**
 * `env` with Claude Code's git-bash set and the bundled git.exe on PATH (in front: the
 * bundled one is the one we know works). Unchanged off Windows, or without any Git.
 */
export function withGitBash(
  env: NodeJS.ProcessEnv,
  resourcesPath: string | undefined,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync
): NodeJS.ProcessEnv {
  if (platform !== 'win32') return env
  const bash = findGitBash(env, resourcesPath, exists)
  if (!bash) return env
  const next: NodeJS.ProcessEnv = { ...env, CLAUDE_CODE_GIT_BASH_PATH: bash }
  const cmd = ownGitRoots(resourcesPath)
    .map((r) => win32.join(r, 'cmd'))
    .find((c) => exists(win32.join(c, 'git.exe')))
  if (cmd) {
    next.PATH = joinPath([cmd, env.PATH ?? env.Path ?? ''], 'win32')
    delete next.Path
  }
  return next
}

/** Puts the above into this process's own environment, once at start-up (Windows only). */
export function useBundledGit(resourcesPath: string | undefined = process.resourcesPath): void {
  if (process.platform !== 'win32') return
  const next = withGitBash(process.env, resourcesPath)
  if (next === process.env) return
  process.env.CLAUDE_CODE_GIT_BASH_PATH = next.CLAUDE_CODE_GIT_BASH_PATH
  if (next.PATH) {
    process.env.PATH = next.PATH
    delete process.env.Path
  }
}
