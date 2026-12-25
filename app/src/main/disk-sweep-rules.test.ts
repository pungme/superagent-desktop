import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildRunning,
  cleanerMayRun,
  runawayLogs,
  ddInUse,
  namedByProcess,
  tmpCopyCandidates,
  dataCopyCandidates,
  diskLow,
  diskRoomy,
  pkgCacheCandidates,
  derivedDataCandidates,
  pickStale,
  safeToDelete,
  simLogCandidates,
  tmpShotCandidates,
  worktreeBuildCandidates,
  worktreeIdle,
  type Candidate
} from './disk-sweep-rules'

const DAY = 86_400_000
const NOW = Date.now()
let dir: string
const age = (p: string, days: number): void => {
  const t = new Date(NOW - days * DAY)
  utimesSync(p, t, t)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sweep-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('DerivedData', () => {
  it('takes old project folders oldest first, not young ones or the module cache', () => {
    const dd = join(dir, 'DerivedData')
    for (const n of ['Old-a', 'Older-b', 'Young-c', 'ModuleCache.noindex'])
      mkdirSync(join(dd, n), { recursive: true })
    age(join(dd, 'Old-a'), 30)
    age(join(dd, 'Older-b'), 60)
    age(join(dd, 'Young-c'), 0.01)
    age(join(dd, 'ModuleCache.noindex'), 90)
    const names = pickStale(derivedDataCandidates(dd), { aggressive: false }, NOW).map((c) =>
      c.path.split('/').pop()
    )
    expect(names).toEqual(['Older-b', 'Old-a'])
  })

  it('a folder with a fresh file inside counts as in use', () => {
    const dd = join(dir, 'DerivedData')
    mkdirSync(join(dd, 'Busy'), { recursive: true })
    writeFileSync(join(dd, 'Busy', 'Build'), 'x')
    age(join(dd, 'Busy'), 40)
    expect(pickStale(derivedDataCandidates(dd), { aggressive: true }, NOW)).toEqual([])
  })

  it('low disk reaches for folders a day old, still never an hour-old one', () => {
    const dd = join(dir, 'DerivedData')
    mkdirSync(join(dd, 'Day'), { recursive: true })
    mkdirSync(join(dd, 'Hour'), { recursive: true })
    age(join(dd, 'Day'), 2)
    age(join(dd, 'Hour'), 0.02)
    const c = derivedDataCandidates(dd)
    expect(pickStale(c, { aggressive: false }, NOW)).toEqual([])
    expect(pickStale(c, { aggressive: true }, NOW).map((x) => x.path)).toEqual([join(dd, 'Day')])
  })
})

describe('DerivedData copies per worktree (ENOSPC 2026-12-21)', () => {
  const H = (h: number): number => h / 24
  const hash = (c: string): string => c.repeat(28)
  const mk = (dd: string, name: string, workspace: string, days: number): string => {
    const p = join(dd, name)
    mkdirSync(join(p, 'Build'), { recursive: true })
    writeFileSync(
      join(p, 'info.plist'),
      `<?xml version="1.0"?><plist><dict><key>WorkspacePath</key>\n\t<string>${workspace}</string></dict></plist>`
    )
    age(join(p, 'Build'), days)
    age(join(p, 'info.plist'), days)
    age(p, days)
    return p
  }

  it('low disk takes the spare copies of a project after 20 minutes, keeps the newest', () => {
    const dd = join(dir, 'DerivedData')
    const wt = (n: string): string => join(dir, 'wt', n, 'App.xcodeproj')
    for (const n of ['a', 'b', 'c', 'x']) mkdirSync(wt(n), { recursive: true })
    mk(dd, `Supercut-${hash('a')}`, wt('a'), H(0.5))
    mk(dd, `Supercut-${hash('b')}`, wt('b'), H(1))
    mk(dd, `Supercut-${hash('c')}`, wt('c'), H(0.1)) // newest: kept
    mk(dd, `Other-${hash('x')}`, wt('x'), H(1)) // the only copy, built an hour ago: kept
    mkdirSync(join(dd, 'CompilationCache.noindex'))
    const c = derivedDataCandidates(dd)
    expect(c.length).toBe(4)
    const names = (m: { aggressive: boolean; critical?: boolean }): string[] =>
      pickStale(c, m, NOW).map((x) => x.path.split('/').pop()!.split('-')[0] + x.path.slice(-1))
    // Before the fix nothing was under 3 h old enough to take: 0 freed while agents hit ENOSPC.
    expect(names({ aggressive: true })).toEqual(['Supercutb', 'Supercuta'])
    // Daily sweep: a spare copy waits a day.
    expect(names({ aggressive: false })).toEqual([])
    // Critical: every folder idle 20 minutes, spares first; never the one built 6 minutes ago.
    expect(names({ aggressive: true, critical: true })).toEqual([
      'Supercutb',
      'Supercuta',
      'Otherx'
    ])
  })

  it('a copy whose worktree is gone is an orphan, taken first', () => {
    const dd = join(dir, 'DerivedData')
    mkdirSync(join(dir, 'live', 'App.xcodeproj'), { recursive: true })
    mk(dd, `App-${hash('g')}`, join(dir, 'gone', 'App.xcodeproj'), H(2))
    mk(dd, `App-${hash('l')}`, join(dir, 'live', 'App.xcodeproj'), H(5))
    const c = derivedDataCandidates(dd)
    expect(c.find((x) => x.path.endsWith('g'))?.orphan).toBe(true)
    // The live one is the only non-orphan copy, so it is not a duplicate.
    expect(c.find((x) => x.path.endsWith('l'))?.dup).toBeFalsy()
    expect(pickStale(c, { aggressive: true }, NOW).map((x) => x.path.slice(-1))).toEqual(['g', 'l'])
  })

  it('a build writing deep inside keeps its folder; a process naming the project too', () => {
    const dd = join(dir, 'DerivedData')
    const ws = join(dir, 'wt', 'busy', 'App.xcodeproj')
    const p = mk(dd, `App-${hash('q')}`, ws, H(2))
    mkdirSync(join(p, 'Build', 'Intermediates.noindex', 'XCBuildData'), { recursive: true })
    age(join(p, 'Build', 'Intermediates.noindex'), H(2))
    // XCBuildData was just written (fresh mtime).
    const c = derivedDataCandidates(dd)
    expect(pickStale(c, { aggressive: true, critical: true }, NOW)).toEqual([])
    const cand = { ...c[0] }
    expect(ddInUse(cand, `xcodebuild -project ${ws} -scheme App build\n`)).toBe(true)
    expect(ddInUse(cand, `node ${join(dir, 'wt', 'busy')}/x.js\n`)).toBe(true)
    expect(ddInUse(cand, `xcodebuild -project ${join(dir, 'wt', 'busy2')}/App.xcodeproj\n`)).toBe(
      false
    )
  })
})

describe('a busy Mac does not stop a cleaner when the disk is low', () => {
  it('waits for a quiet Mac only while there is room', () => {
    const G = 1024 ** 3
    expect(cleanerMayRun(false, 500 * G, 1000 * G)).toBe(true)
    expect(cleanerMayRun(true, 500 * G, 1000 * G)).toBe(false)
    // 926 GB disk with 97 GB free and load 30 on 18 cores (2026-12-21): runs anyway.
    expect(cleanerMayRun(true, 97 * G, 926 * G)).toBe(true)
    expect(cleanerMayRun(true, 30 * G, 0)).toBe(true)
  })
})

describe('runaway logs (Firestore emulator, 61 GB in an hour, 2026-12-22)', () => {
  it('finds big .log files two levels down, never in node_modules, .git, .superagent or by size alone', async () => {
    const big = (p: string): void => {
      mkdirSync(join(p, '..'), { recursive: true })
      writeFileSync(p, Buffer.alloc(65536, 1))
    }
    big(join(dir, 'firebase-debug.log'))
    big(join(dir, 'repo', 'firestore-debug.log'))
    big(join(dir, 'repo', 'deep', 'deeper', 'x.log'))
    big(join(dir, 'node_modules', 'a.log'))
    big(join(dir, '.superagent', 'keep.log'))
    big(join(dir, 'data.db'))
    writeFileSync(join(dir, 'small.log'), 'x')
    const got = (await runawayLogs(dir, 2, 32768))
      .map((p) => p.slice(dir.length + 1))
      .sort()
    expect(got).toEqual(['firebase-debug.log', 'repo/firestore-debug.log'])
    // The real threshold is 1 GB: nothing here is that big.
    expect(await runawayLogs(dir)).toEqual([])
  })
})

describe('/tmp leftovers', () => {
  it('old store copies go, fresh ones, system names and named-in-use ones stay', () => {
    const t = join(dir, 'tmp')
    for (const n of ['desktabs-data', 'fresh-copy', 'claude-501', 'tmux-501'])
      mkdirSync(join(t, n), { recursive: true })
    writeFileSync(join(t, 'desktabs-data', 'cove.db'), 'x')
    writeFileSync(join(t, 'shot.png'), 'x')
    for (const n of [
      'desktabs-data/cove.db',
      'desktabs-data',
      'claude-501',
      'tmux-501',
      'shot.png'
    ])
      age(join(t, n), 3)
    const c = tmpCopyCandidates(t, process.getuid?.() ?? null)
    expect(c.map((x) => x.path.split('/').pop()).sort()).toEqual(['desktabs-data', 'fresh-copy'])
    expect(pickStale(c, { aggressive: false }, NOW).map((x) => x.path)).toEqual([
      join(t, 'desktabs-data')
    ])
    expect(
      namedByProcess(join(t, 'desktabs-data'), `node e2e COVE_PERF_DATA=${t}/desktabs-data\n`)
    ).toBe(true)
    expect(namedByProcess(join(t, 'desktabs-data'), `node ${t}/desktabs-data2/x\n`)).toBe(false)
  })
})

describe('other junk', () => {
  it('sim logs: old files only, at any depth', () => {
    mkdirSync(join(dir, 'logs', 'a'), { recursive: true })
    writeFileSync(join(dir, 'logs', 'a', 'old.log'), 'x')
    writeFileSync(join(dir, 'logs', 'new.log'), 'x')
    age(join(dir, 'logs', 'a', 'old.log'), 10)
    const got = pickStale(simLogCandidates(join(dir, 'logs')), { aggressive: false }, NOW)
    expect(got.map((c) => c.path)).toEqual([join(dir, 'logs', 'a', 'old.log')])
  })

  it('tmp screenshots: images older than 3 days, nothing else', () => {
    writeFileSync(join(dir, 'a.png'), 'x')
    writeFileSync(join(dir, 'b.png'), 'x')
    writeFileSync(join(dir, 'notes.txt'), 'x')
    age(join(dir, 'a.png'), 5)
    age(join(dir, 'notes.txt'), 5)
    const got = pickStale(tmpShotCandidates(dir, null), { aggressive: false }, NOW)
    expect(got.map((c) => c.path)).toEqual([join(dir, 'a.png')])
  })

  it('worktree builds: ignored real folders only, never a symlink or an unvouched one', () => {
    const wt = join(dir, 'wt')
    mkdirSync(join(wt, 'node_modules'), { recursive: true })
    mkdirSync(join(wt, 'dist'), { recursive: true })
    mkdirSync(join(dir, 'shared'), { recursive: true })
    symlinkSync(join(dir, 'shared'), join(wt, 'out'))
    const got = worktreeBuildCandidates(wt, (rel) => rel === 'node_modules' || rel === 'out')
    expect(got.map((c) => c.path)).toEqual([join(wt, 'node_modules')])
  })

  it('a worktree is idle only with no live session and an old chat and folder', () => {
    const mode = { aggressive: false }
    expect(worktreeIdle(true, null, 0, mode, NOW)).toBe(false)
    expect(worktreeIdle(false, NOW - DAY, 0, mode, NOW)).toBe(false)
    expect(worktreeIdle(false, NOW - 9 * DAY, NOW - 9 * DAY, mode, NOW)).toBe(true)
    expect(worktreeIdle(false, null, NOW - 4 * DAY, { aggressive: true }, NOW)).toBe(true)
  })
})

describe('guards', () => {
  it('safeToDelete: inside a root yes; the root, .superagent, the database, outside no', () => {
    const root = join(dir, 'DerivedData')
    mkdirSync(join(root, 'P'), { recursive: true })
    mkdirSync(join(dir, '.superagent', 'x'), { recursive: true })
    mkdirSync(join(dir, 'elsewhere'), { recursive: true })
    expect(safeToDelete(join(root, 'P'), [root])).toBe(true)
    expect(safeToDelete(root, [root])).toBe(false)
    expect(safeToDelete(join(dir, '.superagent', 'x'), [dir])).toBe(false)
    expect(safeToDelete(join(root, 'cove.db'), [root])).toBe(false)
    expect(safeToDelete(join(dir, 'elsewhere'), [root])).toBe(false)
  })

  it('safeToDelete follows symlinks out of the root', () => {
    const root = join(dir, 'r')
    mkdirSync(root, { recursive: true })
    mkdirSync(join(dir, 'outside'), { recursive: true })
    symlinkSync(join(dir, 'outside'), join(root, 'link'))
    expect(safeToDelete(join(root, 'link', 'f'), [root])).toBe(false)
  })

  it('a running build is spotted in the process list', () => {
    expect(buildRunning('/usr/bin/xcodebuild -scheme X test')).toBe(true)
    expect(buildRunning('/bin/zsh\n/Applications/Safari.app')).toBe(false)
  })

  it('pickStale orders oldest first', () => {
    const c = (p: string, d: number): Candidate => ({
      path: p,
      kind: 'sim-log',
      mtimeMs: NOW - d * DAY
    })
    expect(
      pickStale([c('a', 8), c('b', 20)], { aggressive: false }, NOW).map((x) => x.path)
    ).toEqual(['b', 'a'])
  })
})

describe('low disk by share and the new hogs', () => {
  const GB = 1024 ** 3
  it('a nearly full big disk is low even with 44 GB free', () => {
    expect(diskLow(44 * GB, 926 * GB)).toBe(true)
    expect(diskLow(200 * GB, 926 * GB)).toBe(false)
    expect(diskLow(30 * GB, 100 * GB)).toBe(true)
    expect(diskRoomy(70 * GB, 926 * GB)).toBe(false)
    expect(diskRoomy(190 * GB, 926 * GB)).toBe(true)
  })

  it('low disk takes a DerivedData folder a few hours old, never a busy one', () => {
    const dd = join(dir, 'DerivedData')
    mkdirSync(join(dd, 'Old', 'Build', 'Products'), { recursive: true })
    mkdirSync(join(dd, 'Busy', 'Build', 'Products'), { recursive: true })
    for (const p of [
      join(dd, 'Old'),
      join(dd, 'Old', 'Build'),
      join(dd, 'Old', 'Build', 'Products')
    ])
      age(p, 0.5)
    age(join(dd, 'Busy'), 0.5)
    age(join(dd, 'Busy', 'Build'), 0.5)
    const picked = pickStale(derivedDataCandidates(dd), { aggressive: true }, NOW).map((c) =>
      c.path.split('/').pop()
    )
    expect(picked).toContain('Old')
    expect(picked).not.toContain('Busy')
  })

  it('store copies go after a day; package caches only when low', () => {
    const copies = join(dir, 'data-copies')
    mkdirSync(join(copies, 'a'), { recursive: true })
    mkdirSync(join(copies, 'b'), { recursive: true })
    age(join(copies, 'a'), 2)
    expect(
      pickStale(dataCopyCandidates(copies), { aggressive: false }, NOW).map((c) => c.path)
    ).toEqual([join(copies, 'a')])
    mkdirSync(join(dir, '.npm', '_cacache'), { recursive: true })
    age(join(dir, '.npm', '_cacache'), 5)
    const pk = pkgCacheCandidates(dir)
    expect(pickStale(pk, { aggressive: false }, NOW)).toEqual([])
    expect(pickStale(pk, { aggressive: true }, NOW)).toHaveLength(1)
  })
})
