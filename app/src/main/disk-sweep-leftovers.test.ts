import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildOutputIn,
  buildShape,
  copyBase,
  leftoverStale,
  rescueCopies,
  rescueVerdict,
  reposIn,
  safeLeftoverDelete,
  usedByProcess,
  type RescueCopy,
  type RescueFacts
} from './disk-sweep-leftovers'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = Date.now()
let dir: string

/** Make files and folders (a name ending in / is a folder). */
const make = (root: string, entries: string[]): string => {
  for (const e of entries) {
    const p = join(root, e)
    if (e.endsWith('/')) mkdirSync(p, { recursive: true })
    else {
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, 'x')
    }
  }
  return root
}
/** Set every path under root (3 levels) to `ms` ago. */
const ageAll = (root: string, ms: number): void => {
  const t = new Date(NOW - ms)
  const walk = (p: string, left: number): void => {
    try {
      for (const n of readdirSync(p)) {
        const c = join(p, n)
        if (left > 0) walk(c, left - 1)
        utimesSync(c, t, t)
      }
    } catch {
      // a file
    }
  }
  walk(root, 6)
  utimesSync(root, t, t)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'leftovers-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

// Shapes copied from the person's Mac on 2026-12-16.
const DD = [
  'Build/Intermediates.noindex/',
  'Build/Products/',
  'CompilationCache.noindex/',
  'Index.noindex/',
  'Logs/Build/',
  'ModuleCache.noindex/',
  'SDKExplicitPrecompiledModules/',
  'SDKStatCaches.noindex/',
  'SourcePackages/',
  'TestResults/',
  'info.plist'
]

describe('buildShape: judged by contents, never by name alone', () => {
  it('takes Xcode DerivedData whatever the agent called it', () => {
    for (const n of ['dd', 'DD', 'dd-new', 'build535-dd'])
      expect(buildShape(make(join(dir, n), DD))).toBe('xcode-deriveddata')
  })

  it('takes an xcodebuild package .build and an Xcode build/ folder', () => {
    expect(
      buildShape(
        make(join(dir, 'a', '.build'), ['.lock', 'manifest.pif', 'out/Intermediates.noindex/'])
      )
    ).toBe('swiftpm-build')
    expect(
      buildShape(
        make(join(dir, 'b', 'build'), ['XCBuildData/', 'Release-iphonesimulator/', 'App.build/'])
      )
    ).toBe('xcode-build')
  })

  it('never takes a build/ of screenshots, of tracked source, or an empty one', () => {
    // wepush/.superagent/wd231/build
    expect(buildShape(make(join(dir, 'w', 'build'), ['01-list.png', '02-detail.png']))).toBeNull()
    // an Electron app's build/ (entitlements, icons) inside a checkout copy
    expect(
      buildShape(make(join(dir, 'e', 'build'), ['entitlements.mac.plist', 'icon.icns']))
    ).toBeNull()
    // a PHP backend's build/ with .gitkeep and sources
    expect(
      buildShape(make(join(dir, 'p', 'build'), ['.gitkeep', 'config/', 'controllers/']))
    ).toBeNull()
    mkdirSync(join(dir, 'x', 'build'), { recursive: true })
    expect(buildShape(join(dir, 'x', 'build'))).toBeNull()
  })

  it('never takes DerivedData with someone’s file dropped in it', () => {
    expect(buildShape(make(join(dir, 'dd'), [...DD, 'notes.md']))).toBeNull()
  })

  it('needs a strong marker: debug/ and out/ alone are not a build', () => {
    expect(buildShape(make(join(dir, 'q', 'build'), ['debug/', 'out/']))).toBeNull()
  })
})

describe('buildOutputIn', () => {
  it('finds build output deep in .superagent, not inside it, not through links or .git', async () => {
    const sa = join(dir, '.superagent')
    make(join(sa, 'compat', 'push-link', 'dd-new'), DD)
    make(join(sa, 'from-agents', 'wt-a', 'files', 'review', 'dd'), DD)
    make(join(sa, 'wd231', 'build'), ['01-list.png'])
    make(join(sa, 'repo', '.git', 'dd'), DD)
    make(join(dir, 'elsewhere', 'dd'), DD)
    symlinkSync(join(dir, 'elsewhere'), join(sa, 'link'))
    const found = (await buildOutputIn(sa)).map((b) => b.path.slice(sa.length + 1)).sort()
    expect(found).toEqual(['compat/push-link/dd-new', 'from-agents/wt-a/files/review/dd'])
  })
})

describe('leftoverStale: 3 h idle and no process names it', () => {
  it('waits for 3 h of quiet', async () => {
    const dd = make(join(dir, 'dd'), DD)
    ageAll(dd, 2 * HOUR)
    expect(leftoverStale((await buildOutputIn(dir))[0], '', NOW)).toBe(false)
    ageAll(dd, 4 * HOUR)
    expect(leftoverStale((await buildOutputIn(dir))[0], '', NOW)).toBe(true)
  })

  it('a fresh log deep inside keeps it (a build is writing)', async () => {
    const dd = make(join(dir, 'dd'), DD)
    ageAll(dd, 10 * HOUR)
    writeFileSync(join(dd, 'Logs', 'Build', 'now.xcactivitylog'), 'x')
    expect(leftoverStale((await buildOutputIn(dir))[0], '', NOW)).toBe(false)
  })

  it('a running xcodebuild that names it keeps it, absolute or relative', async () => {
    const dd = make(join(dir, 'proj', '.superagent', 'dd'), DD)
    ageAll(dd, 10 * HOUR)
    const [b] = await buildOutputIn(join(dir, 'proj'))
    expect(
      leftoverStale(b, `/usr/bin/xcodebuild -scheme App -derivedDataPath ${dd} build`, NOW)
    ).toBe(false)
    expect(usedByProcess(dd, 'xcodebuild -derivedDataPath .superagent/dd test')).toBe(true)
    expect(usedByProcess(dd, 'xcodebuild -derivedDataPath ./.superagent/dd test')).toBe(true)
    expect(usedByProcess(dd, 'xcodebuild -derivedDataPath .superagent/dd2 test')).toBe(false)
    expect(leftoverStale(b, 'xcodebuild -derivedDataPath /other/dd', NOW)).toBe(true)
  })
})

describe('rescue copies', () => {
  const closedOnMain: RescueFacts = {
    owner: { closed: true, live: false, ticket: 106, title: 'Real-time preview phase 2' },
    worktreeExists: false,
    rescueBranches: [],
    unpushed: false
  }
  const copy = async (name: string, ageMs: number): Promise<RescueCopy> => {
    const p = make(join(dir, '.superagent', 'from-agents', name), ['README.txt'])
    ageAll(p, ageMs)
    return (await rescueCopies(dir)).find((c) => c.name === name)!
  }

  it('names the worktree a copy came from', () => {
    expect(copyBase('wt-mx27np9s')).toBe('wt-mx27np9s')
    expect(copyBase('wt-mx27np9s-unsaved')).toBe('wt-mx27np9s')
    expect(copyBase('wt-mx27np9s-2')).toBe('wt-mx27np9s')
    expect(copyBase('wt-mx27np9s-unsaved-2')).toBe('wt-mx27np9s')
  })

  it('removes a closed agent’s copy after 14 days when its work is on main', async () => {
    expect(rescueVerdict(await copy('wt-a-unsaved', 15 * DAY), closedOnMain, NOW)).toEqual({
      remove: true
    })
  })

  it('keeps it when young, open, live, unknown, unmerged or unpushed', async () => {
    const c = await copy('wt-a', 15 * DAY)
    const keep = (f: Partial<RescueFacts>, now = NOW): ReturnType<typeof rescueVerdict> =>
      rescueVerdict(c, { ...closedOnMain, ...f }, now)
    expect(rescueVerdict(await copy('wt-b', 13 * DAY), closedOnMain, NOW)).toEqual({
      remove: false,
      why: 'young'
    })
    expect(keep({ worktreeExists: true })).toEqual({ remove: false, why: 'worktree' })
    expect(keep({ owner: { ...closedOnMain.owner!, closed: false } })).toEqual({
      remove: false,
      why: 'open'
    })
    expect(keep({ owner: { ...closedOnMain.owner!, live: true } })).toEqual({
      remove: false,
      why: 'open'
    })
    expect(keep({ owner: null })).toEqual({ remove: false, why: 'unknown-agent' })
    expect(keep({ rescueBranches: ['rescue/106-real-time-preview-phase-2'] })).toEqual({
      remove: false,
      why: 'unmerged'
    })
    expect(keep({ rescueBranches: ['rescue/106-real-time-preview-phase-2-wepush-ios'] })).toEqual({
      remove: false,
      why: 'unmerged'
    })
    expect(keep({ unpushed: true })).toEqual({ remove: false, why: 'unpushed' })
    expect(keep({ unpushed: null })).toEqual({ remove: false, why: 'unpushed' })
    // Another agent's rescue branch does not hold this one back.
    expect(keep({ rescueBranches: ['rescue/107-other', 'rescue/1060-x'] })).toEqual({
      remove: true
    })
  })

  it('a new file in an old copy makes it young again', async () => {
    const p = make(join(dir, '.superagent', 'from-agents', 'wt-c'), ['files/a.png'])
    ageAll(p, 30 * DAY)
    writeFileSync(join(p, 'files', 'new.png'), 'x')
    const c = (await rescueCopies(dir))[0]
    expect(rescueVerdict(c, closedOnMain, NOW)).toEqual({ remove: false, why: 'young' })
  })

  it('finds the git repos inside a copy, so unpushed commits can be checked', () => {
    const p = make(join(dir, 'copy'), [
      'files/work2/backend-main/.git/HEAD',
      'files/shots/a.png',
      'x/.git'
    ])
    expect(
      reposIn(p)
        .map((r) => r.slice(p.length + 1))
        .sort()
    ).toEqual(['files/work2/backend-main', 'x'])
  })
})

describe('safeLeftoverDelete', () => {
  it('only a real folder strictly inside a root, never a link or inside .git', () => {
    const root = join(dir, 'p', '.superagent')
    const dd = make(join(root, 'dd'), DD)
    make(join(dir, 'outside', 'dd'), DD)
    symlinkSync(join(dir, 'outside', 'dd'), join(root, 'link'))
    make(join(root, 'r', '.git', 'dd'), DD)
    expect(safeLeftoverDelete(dd, [root])).toBe(true)
    expect(safeLeftoverDelete(root, [root])).toBe(false)
    expect(safeLeftoverDelete(join(root, 'link'), [root])).toBe(false)
    expect(safeLeftoverDelete(join(dir, 'outside', 'dd'), [root])).toBe(false)
    expect(safeLeftoverDelete(join(root, 'r', '.git', 'dd'), [root])).toBe(false)
    expect(safeLeftoverDelete(join(root, 'nope'), [root])).toBe(false)
  })
})
