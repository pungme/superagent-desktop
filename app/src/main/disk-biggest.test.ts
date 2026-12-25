import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Real files, real du and lsof, in a made-up home in the temp folder. */
const h = vi.hoisted(() => ({ kv: new Map<string, string>(), held: [] as string[] | null, projects: [] as { name: string; path: string }[] }))
vi.mock('electron', () => ({ app: { isPackaged: false }, ipcMain: { handle: vi.fn() } }))
vi.mock('./store', () => ({
  kvGet: (k: string) => h.kv.get(k) ?? null,
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  getFullTree: () => [{ workspaces: h.projects }]
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./held-folders', () => ({ heldNow: () => h.held }))
const { cleanHome, clearProvable, deleteBigCache, deleteSupport, lookInside, measureBiggest, oldSupport, openFiles } = await import('./disk-biggest')
const { cacheId } = await import('./big-caches')

const DAY = 86_400_000
let home: string
function folder(ago: number, ...rel: string[]): string {
  const dir = join(home, ...rel)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'f'), 'x'.repeat(50_000))
  const at = (Date.now() - ago) / 1000
  utimesSync(join(dir, 'f'), at, at)
  utimesSync(dir, at, at)
  return dir
}
const list = (path: string, root: string): string => {
  const c = { id: cacheId(path), path, root, app: 'x', title: 'x', bytes: 50_000, touchedAt: 0, tagged: false }
  h.kv.set('disk.biggest', JSON.stringify({ at: 0, items: [], caches: [c] }))
  return c.id
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'clean-home-')))
  h.kv.clear()
  h.held = []
  h.projects = []
  process.env.COVE_USER_DATA = '/tmp/x'
  process.env.COVE_E2E_CLEAN_HOME = home
})

it('a test run never looks at or deletes in the real home', () => {
  expect(cleanHome()).toBe(home)
  delete process.env.COVE_E2E_CLEAN_HOME
  expect(cleanHome()).toBeNull()
  process.env.COVE_E2E_CLEAN_HOME = process.env.HOME
  expect(cleanHome()).toBeNull()
})

describe('what the clean-up agent’s clear does', () => {
  it('empties a package manager’s old downloads and keeps the folder', async () => {
    const dir = folder(3 * DAY, '.npm', '_cacache')
    expect(await clearProvable(list(dir, join(home, '.npm')))).toHaveProperty('freed')
    expect([existsSync(dir), existsSync(join(dir, 'f'))]).toEqual([true, false])
  })
  it('refuses another app’s cache, which the person’s own click deletes', async () => {
    const dir = folder(3 * DAY, 'Library', 'Caches', 'Supercut')
    const id = list(dir, join(home, 'Library', 'Caches'))
    expect(await clearProvable(id)).toEqual({ refused: 'only the person may decide this one' })
    expect(existsSync(join(dir, 'f'))).toBe(true)
    expect((await deleteBigCache(id)).ok).toBe(true)
    expect(existsSync(join(dir, 'f'))).toBe(false)
  })
  it('refuses what was used since it was listed, and an id nobody listed', async () => {
    const dir = folder(60_000, '.npm', '_cacache')
    expect(await clearProvable(list(dir, join(home, '.npm')))).toHaveProperty('refused')
    expect(await clearProvable('nope')).toHaveProperty('refused')
    expect(existsSync(join(dir, 'f'))).toBe(true)
  })
})

describe('the probes of the 2026-12-24 review', () => {
  const TAG = 'Signature: 8a477f597d28d172789f06886806bc55\n'
  const build = (...rel: string[]): string => {
    const dir = folder(3 * DAY, 'proj', ...rel)
    writeFileSync(join(dir, 'CACHEDIR.TAG'), TAG)
    const at = (Date.now() - 3 * DAY) / 1000
    utimesSync(join(dir, 'CACHEDIR.TAG'), at, at)
    utimesSync(dir, at, at)
    return dir
  }
  const bare = (dir: string): void => {
    for (const d of ['objects', 'refs']) mkdirSync(join(dir, d), { recursive: true })
    writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/main')
    const at = (Date.now() - 3 * DAY) / 1000
    for (const p of [join(dir, 'HEAD'), join(dir, 'objects'), join(dir, 'refs'), dir, join(dir, '..')]) utimesSync(p, at, at)
  }
  const clear = (dir: string): ReturnType<typeof clearProvable> => clearProvable(list(dir, join(home, 'proj')))
  const kept = async (dir: string): Promise<void> => {
    expect(await clear(dir)).toHaveProperty('refused')
    expect((await deleteBigCache(list(dir, join(home, 'proj')))).ok).toBe(false)
    expect(existsSync(join(dir, 'f'))).toBe(true)
  }
  beforeEach(() => void (h.projects = [{ name: 'proj', path: join(home, 'proj') }]))

  it('never clears a build folder by itself, for a hand-written file may be in it; the person’s click does', async () => {
    for (const at of [['.superagent', 'page', 'target'], ['.worktrees', 'wt-1', '.build']]) {
      const dir = build(...at)
      writeFileSync(join(dir, 'notes.md'), 'by hand')
      const then = (Date.now() - 3 * DAY) / 1000
      for (const p of [join(dir, 'notes.md'), dir]) utimesSync(p, then, then)
      expect(await clear(dir)).toEqual({ refused: 'only the person may decide this one' })
      expect(existsSync(join(dir, 'notes.md'))).toBe(true)
      // So the refusals below mean something.
      expect((await deleteBigCache(list(dir, join(home, 'proj')))).ok).toBe(true)
      expect(existsSync(join(dir, 'f'))).toBe(false)
    }
  })
  it('keeps a tagged .superagent with a report in it, and a tagged folder with an ordinary name', async () => {
    await kept(build('.superagent'))
    await kept(build('.worktrees', 'wt-1', 'render'))
  })
  it('keeps a build folder with a repository somewhere in it', async () => {
    const dir = build('.worktrees', 'wt-1', '.build')
    folder(3 * DAY, 'proj', '.worktrees', 'wt-1', '.build', 'a', 'b', 'c', 'd', '.git')
    await kept(dir)
  })
  it('keeps a build folder with a bare repository in it, but not a package manager’s own copies', async () => {
    const dir = build('.worktrees', 'wt-1', '.build')
    bare(join(dir, 'backup.git'))
    await kept(dir)
    const spm = folder(3 * DAY, 'Library', 'Caches', 'org.swift.swiftpm')
    bare(join(spm, 'swift-nio-1a2b'))
    expect(await clearProvable(list(spm, join(home, 'Library', 'Caches')))).toHaveProperty('freed')
  })
  it('keeps one written to deep down a moment ago', async () => {
    const dir = build('.worktrees', 'wt-1', '.build')
    const deep = folder(3 * DAY, 'proj', '.worktrees', 'wt-1', '.build', 'a', 'b', 'c', 'd', 'e')
    writeFileSync(join(deep, 'now.o'), 'x')
    expect(await lookInside(dir, 10)).toEqual({ git: false, bare: false, recent: true })
    await kept(dir)
  })
  it('keeps everything in a working or waiting agent’s folder, and when nobody could say', async () => {
    const dir = build('.worktrees', 'wt-1', '.build')
    h.held = [join(home, 'proj', '.worktrees', 'wt-1')]
    await kept(dir)
    h.held = null
    await kept(dir)
  })
  it('does not even offer one in an agent’s folder or with a repository in it', async () => {
    const seed = join(home, 'seed')
    execFileSync('/usr/sbin/mkfile', ['256m', seed])
    const big = (wt: string): string => {
      const dir = build('.worktrees', wt, '.build')
      // Clones: each counts in full for du and takes no room.
      for (let i = 0; i < 5; i++) execFileSync('/bin/cp', ['-c', seed, join(dir, `part-${i}`)])
      const at = (Date.now() - 3 * DAY) / 1000
      for (let i = 0; i < 5; i++) utimesSync(join(dir, `part-${i}`), at, at)
      return dir
    }
    big('held')
    const free = big('free')
    mkdirSync(join(big('repo'), 'a', '.git'), { recursive: true })
    bare(join(big('bare'), 'backup.git'))
    h.held = [join(home, 'proj', '.worktrees', 'held')]
    expect((await measureBiggest())!.caches.map((c) => c.path)).toEqual([free])
  }, 30_000)
  it('sees an open file in a folder with a non-ASCII name, without a locale of its own', async () => {
    const dir = folder(3 * DAY, 'Library', 'Caches', 'Café Müller')
    const id = list(dir, join(home, 'Library', 'Caches'))
    const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_CTYPE: process.env.LC_CTYPE }
    for (const k of Object.keys(saved)) delete process.env[k]
    const fd = openSync(join(dir, 'f'), 'r')
    try {
      expect((await deleteBigCache(id)).ok).toBe(false)
      expect(existsSync(join(dir, 'f'))).toBe(true)
    } finally {
      closeSync(fd)
      for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    }
    expect((await deleteBigCache(id)).ok).toBe(true)
  })
  it('sees an open file under names lsof escapes', async () => {
    // Joined emoji, a brand-new one, zero-width space, soft hyphen, BOM, right-to-left mark; with one it prints.
    const names = ['family 👨‍👩‍👧', 'new \u{1FAE9}', 'zw\u200bsp', 'soft\u00adhyphen', 'bom\ufeffx', 'rtl\u202ex', 'rocket 🚀']
    const dirs = names.map((n) => folder(3 * DAY, 'Library', 'Caches', n))
    const fds = dirs.map((d) => openSync(join(d, 'f'), 'r'))
    try {
      for (const d of dirs) expect((await deleteBigCache(list(d, join(home, 'Library', 'Caches')))).ok, d).toBe(false)
    } finally {
      fds.forEach((fd) => closeSync(fd))
    }
    expect((await deleteBigCache(list(dirs[0], join(home, 'Library', 'Caches')))).ok).toBe(true)
  }, 60_000)
  it('a list of open files that failed, was cut off or is not whole is no answer', async () => {
    const script = (body: string): string => {
      const p = join(home, `lsof-${Math.random()}`)
      writeFileSync(p, `#!/bin/bash\n${body}\n`)
      chmodSync(p, 0o755)
      return p
    }
    expect(await openFiles(script(`echo p${process.pid}; exit 1`))).toBeNull()
    expect(await openFiles(script(`echo p${process.pid}; kill -9 $$`))).toBeNull()
    expect(await openFiles(script('echo p1'))).toBeNull()
    expect(await openFiles(join(home, 'missing'))).toBeNull()
    expect(await openFiles(script(`echo p${process.pid}`))).toContain('p')
    expect(await openFiles()).toContain(`p${process.pid}\n`)
  })
})

describe('old iOS DeviceSupport folders', () => {
  const at = ['Library', 'Developer', 'Xcode', 'iOS DeviceSupport']
  it('lists only version folders untouched for a month, and deletes only one of those', async () => {
    const old = folder(60 * DAY, ...at, 'iPhone15,2 26.1 (23B85)')
    const fresh = folder(2 * DAY, ...at, 'iPhone18,1 27.1 (24B75)')
    const other = folder(60 * DAY, ...at, 'my stuff')
    symlinkSync(other, join(home, ...at, 'iPhone1,1 1.0 (1A1)'))
    expect((await oldSupport()).map((s) => s.name)).toEqual(['iPhone15,2 26.1 (23B85)'])
    for (const p of [fresh, other, home]) expect(await deleteSupport(cacheId(p))).toHaveProperty('refused')
    expect(await deleteSupport(cacheId(old))).toHaveProperty('freed')
    expect([existsSync(old), existsSync(fresh), existsSync(other)]).toEqual([false, true, true])
  })
})
