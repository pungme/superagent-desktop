import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildRunning,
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
    for (const p of [join(dd, 'Old'), join(dd, 'Old', 'Build'), join(dd, 'Old', 'Build', 'Products')])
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
