import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { beforeEach, describe, expect, it } from 'vitest'
import { cacheRefusal, cacheRoots, cachesIn, emptyCache, isTagged, openUnder, parseDu, provable, refusalText, taggedIn, type Inside } from './big-caches'

const GB = 1024 ** 3
const NOW = Date.now()
const TAG = 'Signature: 8a477f597d28d172789f06886806bc55\n# made by swift'
let home: string
let lib: string
const old = (p: string): void => utimesSync(p, (NOW - 3_600_000) / 1000, (NOW - 3_600_000) / 1000)
/** A folder with one file, all last changed an hour ago. */
function folder(...rel: string[]): string {
  const dir = join(home, ...rel)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'f'), 'x')
  for (let p = dir; p.startsWith(home) && p !== home; p = dirname(p)) old(p)
  old(join(dir, 'f'))
  return dir
}
const QUIET: Inside = { git: false, bare: false, recent: false }
const LSOF = 'p1\ncSafari\nn/Users/me/x\n'

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'big-caches-')))
  lib = join(home, 'Library', 'Caches')
  mkdirSync(lib, { recursive: true })
})

describe('finding large caches', () => {
  it('names the part that grew, the whole when no part did, and nothing of macOS or Superagent', () => {
    const at = (gb: number, ...rel: string[]): [string, number] => [folder('Library', 'Caches', ...rel), gb * GB]
    const sizes = new Map([
      at(47, 'Supercut'), at(45, 'Supercut', 'motion'), at(1.5, 'Supercut', 'listening'), at(0.4, 'Supercut', 'previews'),
      at(3, 'ms-playwright'), at(0.4, 'ms-playwright', 'chromium-1'),
      at(5, 'sa-dsym'), at(0.5, 'Cypress'), at(9, 'com.apple.python'), at(4, 'SuperAgent')
    ])
    expect(cachesIn(lib, sizes).map((c) => [c.title, c.bytes / GB])).toEqual([
      ['Supercut: motion', 45], ['Supercut: listening', 1.5], ['Playwright browsers', 3], ['sa-dsym', 5]
    ])
  })
  it('in ~/.npm and ~/.gradle only the cache folders', () => {
    const root = join(home, '.npm')
    const sizes = new Map([[folder('.npm', '_cacache'), 2 * GB], [folder('.npm', '_logs'), 2 * GB]])
    expect(cachesIn(root, sizes).map((c) => c.title)).toEqual(['npm packages'])
  })
  it('a folder its maker marked, not one that only has a file of that name', async () => {
    const p = join(home, 'proj')
    const yes = folder('proj', 'pkg', '.build-cache')
    writeFileSync(join(yes, 'CACHEDIR.TAG'), TAG)
    writeFileSync(join(folder('proj', 'notes'), 'CACHEDIR.TAG'), 'my notes')
    writeFileSync(join(folder('proj', 'node_modules', 'x'), 'CACHEDIR.TAG'), TAG)
    symlinkSync(yes, join(p, 'link'))
    expect(await taggedIn(p)).toEqual([yes])
    expect(isTagged(join(p, 'notes'))).toBe(false)
  })
  it('reads du', () => {
    expect([...parseDu('12\t/a/b c\n4\t/a\nbad\n')]).toEqual([['/a/b c', 12288], ['/a', 4096]])
  })
})

describe('deleting one, on the person’s click', () => {
  const ask = (path: string, root = lib, lsof: string | null = LSOF, inside: Inside | null = QUIET, held: string[] | null = []): string | undefined =>
    cacheRefusal({ path, root }, home, lsof, inside, held)?.why

  it('allows a quiet cache, and empties it but keeps the folder', async () => {
    const dir = folder('Library', 'Caches', 'Supercut', 'motion')
    mkdirSync(join(dir, 'deep', 'er'), { recursive: true })
    old(join(dir, 'deep', 'er')); old(join(dir, 'deep')); old(dir)
    expect(ask(dir)).toBeUndefined()
    const beside = folder('Library', 'Caches', 'Supercut', 'listening')
    await emptyCache(dir)
    expect(readdirSync(dir)).toEqual([])
    expect(readdirSync(beside)).toEqual(['f'])
  })
  it('refuses one that is open, was just written to, or could not be checked', () => {
    const dir = folder('Library', 'Caches', 'Supercut', 'motion')
    const lsof = `p1\ncSupercut\nn${dir}/f\np2\ncSafari\nn${dir}-other/f\n`
    expect(openUnder(dir, lsof)).toEqual(['Supercut'])
    expect(ask(dir, lib, lsof)).toBe('open')
    expect(refusalText({ why: 'open', by: ['Supercut'] }, 'x')).toBe('Supercut has files open in it. Quit it, then press Delete again.')
    expect(ask(dir, lib, null)).toBe('open')
    expect(ask(dir, lib, '')).toBe('open')
    // Nobody could look inside, or say who holds what: not deleted.
    expect(ask(dir, lib, LSOF, null)).toBe('open')
    expect(ask(dir, lib, LSOF, QUIET, null)).toBe('agent')
    expect(ask(dir, lib, LSOF, { git: false, bare: false, recent: true })).toBe('busy')
    expect(ask(dir, lib, LSOF, { git: true, bare: false, recent: false })).toBe('work')
  })
  it('sees an open file whichever way its name is composed', () => {
    const dir = folder('Library', 'Caches', 'Café Müller'.normalize('NFC'))
    expect(ask(dir, lib, `p1\ncEditor\nn${`${dir}/x`.normalize('NFD')}\n`)).toBe('open')
    expect(ask(folder('Library', 'Caches', 'odd\\name'))).toBe('open') // lsof writes that its own way
  })
  it('refuses anything that is not a cache by its place', () => {
    folder('Documents')
    symlinkSync(join(home, 'Documents'), join(lib, 'evil'))
    expect(ask(join(lib, 'evil'))).toBe('not-a-cache')
    symlinkSync(home, join(lib, 'up'))
    expect(ask(join(lib, 'up', 'Documents'))).toBe('not-a-cache')
    expect(ask(lib)).toBe('not-a-cache')
    expect(ask(join(home, 'Documents'))).toBe('not-a-cache')
    expect(ask(folder('Library', 'Caches', 'com.apple.Safari'))).toBe('not-a-cache')
    expect(ask(folder('Library', 'Caches', 'SuperAgent', 'data'))).toBe('not-a-cache')
    expect(ask(folder('.npm', '_logs'), join(home, '.npm'))).toBe('not-a-cache')
    expect(ask(join(lib, 'missing'))).toBe('gone')
  })
  it('in a project only what is marked, checked again at the click', () => {
    const root = join(home, 'proj')
    const dir = folder('proj', '.build')
    expect(ask(dir, root)).toBe('not-a-cache')
    writeFileSync(join(dir, 'CACHEDIR.TAG'), TAG)
    old(join(dir, 'CACHEDIR.TAG')); old(dir)
    expect(ask(dir, root)).toBeUndefined()
    expect(cacheRoots(home)).not.toContain(root)
  })
})

describe('what the clean-up agent may clear without asking', () => {
  const DAY = 24 * 3_600_000
  const may = (path: string, root: string, ago = 2 * DAY): boolean => provable({ path, root, touchedAt: NOW - ago }, home, NOW)
  it('a package manager’s downloads, unused for a day', () => {
    expect(may(folder('.npm', '_cacache'), join(home, '.npm'))).toBe(true)
    expect(may(folder('.npm', '_cacache'), join(home, '.npm'), DAY / 2)).toBe(false)
  })
  it('a tag alone proves nothing: never .superagent, .worktrees or a copy’s root, for the agent or the person', async () => {
    const root = join(home, 'proj')
    const no = [['.superagent'], ['.worktrees'], ['.worktrees', 'wt-1'], ['.worktrees', 'target'], ['.worktrees', 'wt-1', 'render']]
    for (const rel of no) {
      const dir = folder('proj', ...rel)
      writeFileSync(join(dir, 'CACHEDIR.TAG'), TAG)
      expect(may(dir, root), rel.join('/')).toBe(false)
      expect(cacheRefusal({ path: dir, root }, home, LSOF, QUIET, [])?.why, rel.join('/')).toBe('not-a-cache')
    }
    expect(await taggedIn(root)).toEqual([])
  })
  it('never another app’s cache, not even a marked one, nor a tool’s browsers', () => {
    const app = folder('Library', 'Caches', 'Supercut', 'motion')
    writeFileSync(join(app, 'CACHEDIR.TAG'), TAG)
    expect(may(app, lib)).toBe(false)
    expect(may(folder('Library', 'Caches', 'ms-playwright'), lib)).toBe(false)
  })
  it('in a project only a marked folder where only agents work', () => {
    const root = join(home, 'proj')
    const theirs = folder('proj', '.worktrees', 'wt-1', '.build')
    expect(may(theirs, root)).toBe(false)
    writeFileSync(join(theirs, 'CACHEDIR.TAG'), TAG)
    expect(may(theirs, root)).toBe(true)
    const own = folder('proj', '.build')
    writeFileSync(join(own, 'CACHEDIR.TAG'), TAG)
    expect(may(own, root)).toBe(false)
  })
})

it('no sweep, tool or agent reaches the delete: only the person’s click, in Settings or on the card', () => {
  const callers = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true, recursive: true })
      .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name))
      .map((e) => join(e.parentPath, e.name))
      .filter((f) => /\bdeleteBigCache\(|\bemptyCache\(/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(dir.length + 1))
  expect(existsSync(__dirname)).toBe(true)
  expect(callers(__dirname).sort()).toEqual(['big-caches.ts', 'cleanup-agent.ts', 'disk-biggest.ts'])
  // The clean-up agent's file: only below the person's answer, never in what the agent runs.
  const agent = readFileSync(join(__dirname, 'cleanup-agent.ts'), 'utf8')
  const answer = agent.indexOf('export async function answerCleanup')
  for (const m of agent.matchAll(/\bdelete(?:BigCache|Support)\(/g)) expect(m.index).toBeGreaterThan(answer)
})
