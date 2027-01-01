import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { kindOf, readAppFacts } from './ship-facts-app'

let root = ''
const git = (dir: string, ...a: string[]): void => void execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { stdio: 'pipe' })
function make(name: string, files: Record<string, string>): string {
  const dir = join(root, name)
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true })
    writeFileSync(join(dir, f), s)
  }
  return dir
}
function commit(dir: string, ...subjects: string[]): void {
  for (const s of subjects) git(dir, 'commit', '-q', '--allow-empty', '-m', s)
}
const web = JSON.stringify({ scripts: { dev: 'vite' } })
beforeAll(() => void (root = mkdtempSync(join(tmpdir(), 'ship-facts-'))))
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

it('tells a web, an iPhone and a Mac app apart', () => {
  expect(kindOf(make('w', { 'package.json': web }))).toBe('web')
  expect(kindOf(make('s', { 'index.html': '<h1>' }))).toBe('web')
  expect(kindOf(make('e', { 'package.json': '{"scripts":{"dev":"x"},"devDependencies":{"electron":"1"}}' }))).toBe('mac')
  expect(kindOf(make('i', { 'A.xcodeproj/project.pbxproj': 'IPHONEOS_DEPLOYMENT_TARGET = 18.0' }))).toBe('iphone')
  expect(kindOf(make('m', { 'A.xcodeproj/project.pbxproj': 'MACOSX_DEPLOYMENT_TARGET = 15.0' }))).toBe('mac')
  expect(kindOf(make('l', { 'package.json': '{"name":"lib"}' }))).toBeUndefined()
  expect(kindOf(make('b', { 'package.json': '{broken' }))).toBeUndefined()
  expect(kindOf(make('n', { 'package.json': 'null' }))).toBeUndefined()
})
it('counts what changed since the last release, without the bookkeeping', async () => {
  const dir = make('shop', { 'web/package.json': web, 'README.md': 'x' })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '-A')
  commit(dir, 'First')
  git(dir, 'tag', 'v1.4.0')
  commit(dir, 'Cart keeps its items', '1.5.0', 'Search is faster')
  const [f] = await readAppFacts(dir)
  expect(f).toMatchObject({ project: 'shop', at: join(dir, 'web'), kind: 'web', git: true, since: '1.4.0', count: 2, subjects: ['Search is faster', 'Cart keeps its items'] })
})
it('no release yet, another branch name, and no git at all are said as they are', async () => {
  const a = make('young', { 'package.json': web })
  git(a, 'init', '-q', '-b', 'trunk')
  commit(a, 'One', 'Two')
  expect((await readAppFacts(a))[0]).toMatchObject({ since: '', count: 2, git: true })
  git(a, 'tag', 'v0.1.0')
  commit(a, 'Three')
  expect((await readAppFacts(a))[0]).toMatchObject({ since: '0.1.0', count: 1 })
  // A repository of several names its tags after the folder.
  git(a, 'tag', 'services/api/v0.2.0')
  commit(a, 'Four')
  expect((await readAppFacts(a))[0]).toMatchObject({ since: '0.2.0', count: 1 })
  const empty = make('empty', { 'index.html': '' })
  git(empty, 'init', '-q', '-b', 'main')
  expect((await readAppFacts(empty))[0]).toMatchObject({ since: '', count: 0, git: true })
  expect((await readAppFacts(make('plain', { 'index.html': '' })))[0]).toMatchObject({ git: false, kind: 'web', count: 0 })
})
it('a folder of repositories: the app comes before a library, and each says which it is', async () => {
  for (const [n, files] of Object.entries({ 'suite/site': { 'package.json': web }, 'suite/lib': { 'package.json': '{}' } } as Record<string, Record<string, string>>)) {
    const d = make(n, files)
    git(d, 'init', '-q', '-b', 'main')
    commit(d, 'One')
  }
  const all = await readAppFacts(join(root, 'suite'))
  expect(all.map((f) => f.project)).toEqual(['suite: site', 'suite: lib'])
})
