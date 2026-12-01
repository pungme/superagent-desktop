import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { cleanDerivedOrphans, cleanStoreCopies, refuseLive } from './store-copy-cleanup'
import { derivedOrphan, judgeGroup } from '../shared/store-copies'
import { ownerLookup } from './store-copy-schedule'

const SQLITE = Buffer.concat([Buffer.from('SQLite format 3\0', 'latin1'), Buffer.alloc(4000)])
const DAY = 24 * 3_600_000

let tmp: string
let sa: string // a project's .superagent
let live: string // the live data folder

const db = (dir: string, name = 'cove.db'): string => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), SQLITE)
  return join(dir, name)
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sc-clean-'))
  sa = join(tmp, 'project', '.superagent')
  live = join(tmp, 'Application Support', 'SuperAgent')
  mkdirSync(sa, { recursive: true })
  db(live)
  db(live, 'transcripts.sqlite')
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

const run = (
  over: Partial<Parameters<typeof cleanStoreCopies>[0]> = {}
): ReturnType<typeof cleanStoreCopies> =>
  cleanStoreCopies({
    roots: () => [sa],
    liveDirs: [live],
    openPaths: async () => new Set(),
    now: () => Date.now() + 2 * DAY,
    ...over
  })

describe('store copies', () => {
  it('removes an old copy nobody has open, and the folder it leaves empty', async () => {
    const dir = join(sa, 'perf-data')
    db(dir)
    db(dir, 'transcripts.sqlite')
    writeFileSync(join(dir, 'cove.db-wal'), 'x')
    const r = await run()
    expect(r.copies).toBe(1)
    expect(r.files).toBe(3)
    expect(existsSync(dir)).toBe(false)
    expect(r.bytes).toBeGreaterThan(8000)
  })

  it('keeps a screenshot beside a copy, and so the folder', async () => {
    const dir = join(sa, 'shots-data')
    db(dir)
    writeFileSync(join(dir, 'light.png'), 'png')
    mkdirSync(join(dir, 'video'))
    writeFileSync(join(dir, 'video', 'a.mp4'), 'v')
    writeFileSync(join(dir, 'report.md'), 'r')
    const r = await run()
    expect(r.copies).toBe(1)
    expect(existsSync(join(dir, 'cove.db'))).toBe(false)
    expect(existsSync(join(dir, 'light.png'))).toBe(true)
    expect(existsSync(join(dir, 'video', 'a.mp4'))).toBe(true)
    expect(existsSync(join(dir, 'report.md'))).toBe(true)
  })

  it('keeps a copy a process has open (real lsof: this test holds the file)', async () => {
    const dir = join(sa, 'busy-data')
    const path = db(dir)
    const fd = openSync(path, 'r')
    try {
      const r = await cleanStoreCopies({
        roots: () => [sa],
        liveDirs: [live],
        now: () => Date.now() + 2 * DAY
      })
      expect(r.copies).toBe(0)
      expect(r.kept['a process has it open']).toBe(1)
      expect(existsSync(path)).toBe(true)
    } finally {
      closeSync(fd)
    }
    const after = await cleanStoreCopies({
      roots: () => [sa],
      liveDirs: [live],
      now: () => Date.now() + 2 * DAY
    })
    expect(after.copies).toBe(1)
  })

  it('keeps everything when it cannot tell what is open', async () => {
    const path = db(join(sa, 'x-data'))
    const r = await run({ openPaths: async () => null })
    expect(r.copies).toBe(0)
    expect(existsSync(path)).toBe(true)
  })

  it('keeps a recent copy, and removes one whose agent is closed after half an hour', async () => {
    const recent = db(join(sa, 'new-data'))
    let r = await run({ now: () => Date.now() + 5 * 60_000 })
    expect(r.copies).toBe(0)
    expect(existsSync(recent)).toBe(true)
    r = await run({ now: () => Date.now() + 60 * 60_000, ownerOf: () => 'closed' })
    expect(r.copies).toBe(1)
    expect(r.items[0].why).toBe('its agent is closed')
  })

  it('keeps an old copy whose agent is still open', async () => {
    const p = db(join(sa, 'mine-data'))
    const r = await run({ ownerOf: () => 'open' })
    expect(r.copies).toBe(0)
    expect(existsSync(p)).toBe(true)
  })

  it('reads the owners from the copy helper note', async () => {
    const dir = join(sa, 'helper')
    db(dir)
    writeFileSync(join(dir, 'copy.json'), JSON.stringify({ owners: ['chat-a', 'chat-b'] }))
    let seen: string[] = []
    const r = await run({
      now: () => Date.now() + 60 * 60_000,
      ownerOf: (_d, owners) => {
        seen = owners
        return 'closed'
      }
    })
    expect(seen).toEqual(['chat-a', 'chat-b'])
    expect(r.copies).toBe(1)
    expect(existsSync(dir)).toBe(false) // the note went with its copy
  })

  it('refuses the live store: the folder itself, a link into it, a link to it', async () => {
    expect(await refuseLive(join(live, 'cove.db'), [live])).toBe(true)
    expect(await refuseLive(live, [live])).toBe(true)
    expect(await refuseLive(join(sa, 'nope'), [live])).toBe(false)
    // A root that is the live folder, and a link inside a root that points at it.
    symlinkSync(live, join(sa, 'link-to-live'))
    const r1 = await run({ roots: () => [live, join(sa, 'link-to-live')] })
    expect(r1.copies).toBe(0)
    const r2 = await run()
    expect(r2.copies).toBe(0)
    expect(existsSync(join(live, 'cove.db'))).toBe(true)
    expect(existsSync(join(live, 'transcripts.sqlite'))).toBe(true)
  })

  it('refuses a root that sits inside the live folder', async () => {
    const inside = join(live, '.superagent')
    db(join(inside, 'copy-data'))
    const r = await run({ roots: () => [inside] })
    expect(r.copies).toBe(0)
    expect(existsSync(join(inside, 'copy-data', 'cove.db'))).toBe(true)
  })

  it('leaves a file named like a store that is not a database', async () => {
    const dir = join(sa, 'odd')
    mkdirSync(dir)
    writeFileSync(join(dir, 'cove.db'), 'just some notes')
    const r = await run()
    expect(r.copies).toBe(0)
    expect(existsSync(join(dir, 'cove.db'))).toBe(true)
  })

  it('does not follow links and skips node_modules', async () => {
    const outside = join(tmp, 'elsewhere')
    const p = db(outside)
    symlinkSync(outside, join(sa, 'ln'))
    const nm = db(join(sa, 'node_modules', 'pkg'))
    const r = await run()
    expect(r.copies).toBe(0)
    expect(existsSync(p)).toBe(true)
    expect(existsSync(nm)).toBe(true)
  })

  it('a dry run removes nothing and says what it would', async () => {
    const dir = join(sa, 'dry-data')
    db(dir)
    const r = await run({ dryRun: true })
    expect(r.dryRun).toBe(true)
    expect(r.copies).toBe(1)
    expect(r.bytes).toBeGreaterThan(0)
    expect(existsSync(join(dir, 'cove.db'))).toBe(true)
  })

  it('finds copies in worktree and from-agents folders too', async () => {
    const wt = join(tmp, 'project', '.worktrees', 'wt-1', '.superagent')
    db(join(wt, 'a-data'))
    db(join(sa, 'from-agents', 'wt-0', 'b-data'))
    const r = await run({ roots: () => [sa, wt] })
    expect(r.copies).toBe(2)
  })
})

describe('judging a copy', () => {
  const base = {
    dir: '/x',
    files: [{ name: 'cove.db', bytes: 5, ageMs: 2 * DAY }],
    sqliteOk: { 'cove.db': true },
    foreign: 0,
    open: false as const,
    owner: 'unknown' as const
  }
  it('goes when old and idle, stays when anything is doubtful', () => {
    expect(judgeGroup(base).keep).toBe(false)
    expect(judgeGroup({ ...base, open: 'unknown' }).keep).toBe(true)
    expect(judgeGroup({ ...base, open: true }).keep).toBe(true)
    expect(judgeGroup({ ...base, owner: 'open' }).keep).toBe(true)
    expect(judgeGroup({ ...base, files: [{ ...base.files[0], ageMs: 1000 }] }).keep).toBe(true)
    expect(judgeGroup({ ...base, foreign: 2 }).removeDir).toBe(false)
  })
})

describe('Xcode DerivedData of agent copies that are gone', () => {
  const d = {
    name: 'SuperAgent-ehhpqmyvcnyzgvgilabqmrgzorll',
    workspace: '/p/.worktrees/wt-1/superagent-ios/SuperAgent.xcodeproj',
    exists: false,
    ageMs: 3 * DAY,
    bytes: 1,
    inUse: false
  }
  it('rules', () => {
    expect(derivedOrphan(d).remove).toBe(true)
    expect(derivedOrphan({ ...d, exists: true }).remove).toBe(false)
    expect(derivedOrphan({ ...d, inUse: true }).remove).toBe(false)
    expect(derivedOrphan({ ...d, ageMs: 1000 }).remove).toBe(false)
    expect(derivedOrphan({ ...d, workspace: '/Users/me/app/App.xcodeproj' }).remove).toBe(false)
    expect(derivedOrphan({ ...d, workspace: null }).remove).toBe(false)
    expect(derivedOrphan({ ...d, name: 'ModuleCache.noindex' }).remove).toBe(false)
  })

  it('removes only the orphan, keeps one whose folder exists and one that is in use', async () => {
    const dd = join(tmp, 'DerivedData')
    const mk = (n: string): string => {
      mkdirSync(join(dd, n, 'Build'), { recursive: true })
      writeFileSync(join(dd, n, 'Build', 'f'), 'x')
      return n
    }
    const gone = mk('App-aaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    const alive = mk('App-bbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    const busy = mk('App-cccccccccccccccccccccccccccc')
    mkdirSync(join(tmp, 'p', '.worktrees', 'wt-live'), { recursive: true })
    const ws: Record<string, string> = {
      [gone]: join(tmp, 'p', '.worktrees', 'wt-gone', 'a.xcodeproj'),
      [alive]: join(tmp, 'p', '.worktrees', 'wt-live', 'a.xcodeproj'),
      [busy]: join(tmp, 'p', '.worktrees', 'wt-gone2', 'a.xcodeproj')
    }
    mkdirSync(ws[alive].replace('/a.xcodeproj', ''), { recursive: true })
    writeFileSync(ws[alive], 'x')
    const r = await cleanDerivedOrphans({
      dir: dd,
      now: () => Date.now() + 3 * DAY,
      workspaceOf: async (f) => ws[f.split('/').pop()!],
      processes: async () => `xcodebuild -derivedDataPath ${join(dd, busy)}`
    })
    expect(r.names).toEqual([gone])
    expect(existsSync(join(dd, gone))).toBe(false)
    expect(existsSync(join(dd, alive))).toBe(true)
    expect(existsSync(join(dd, busy))).toBe(true)
  })

  it('touches nothing when it cannot read the process list', async () => {
    const dd = join(tmp, 'DerivedData')
    mkdirSync(join(dd, 'App-aaaaaaaaaaaaaaaaaaaaaaaaaaaa'), { recursive: true })
    const r = await cleanDerivedOrphans({
      dir: dd,
      now: () => Date.now() + 3 * DAY,
      workspaceOf: async () => '/p/.worktrees/x/a.xcodeproj',
      processes: async () => null
    })
    expect(r.removed).toBe(0)
  })
})

describe('which agent made a copy', () => {
  const rows = (
    map: Record<string, { closedAt: number | null }[]>
  ): ReturnType<typeof ownerLookup> =>
    ownerLookup({ byId: (id) => map[id] ?? [], byCopy: (n) => map[`copy:${n}`] ?? [] })
  it('by the copy helper note: closed, gone, or open', () => {
    const o = rows({ a: [{ closedAt: 5 }], b: [{ closedAt: null }] })
    expect(o('/x', ['a'])).toBe('closed')
    expect(o('/x', ['gone'])).toBe('closed')
    expect(o('/x', ['a', 'b'])).toBe('open')
  })
  it('by the agent folder it sits in', () => {
    const o = rows({
      'copy:wt-1': [{ closedAt: 9 }],
      'copy:wt-2': [{ closedAt: null }, { closedAt: 9 }]
    })
    expect(o('/p/.worktrees/wt-1/.superagent/x-data', [])).toBe('closed')
    expect(o('/p/.superagent/from-agents/wt-1/x-data', [])).toBe('closed')
    expect(o('/p/.worktrees/wt-2/.superagent/x', [])).toBe('open')
    expect(o('/p/.worktrees/wt-3/.superagent/x', [])).toBe('unknown')
    expect(o('/p/.superagent/perf-data', [])).toBe('unknown')
  })
})
