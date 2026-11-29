import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  installBeforeShell,
  installIn,
  ownDependencies,
  pruneBuildOutputs,
  sameLockfile
} from './agent-folders'

describe('installIn', () => {
  it.each([
    ['npm ci', 'ci', '/c', false],
    ['npm install', 'install', '/c', true],
    ['npm i --no-audit', 'install', '/c', true],
    ['cd app && npm ci', 'ci', '/c/app', false],
    ['pnpm install --frozen-lockfile', 'install', '/c', true],
    ['yarn', 'install', '/c', true],
    ['npm install left-pad', 'install', '/c', false],
    ['pnpm add zod', 'change', '/c', false],
    ['npm uninstall left-pad', 'change', '/c', false],
    ['yarn up', 'change', '/c', false]
  ])('%s', (cmd, kind, dir, plain) => {
    expect(installIn(cmd, '/c')).toEqual({ kind, dir, plain })
  })
  it.each([
    ['git pull && npm ci', 'ci', '/c'],
    ['cd app; npm ci', 'ci', '/c/app'],
    ['(cd app && npm i)', 'install', '/c/app'],
    ['cd a && cd b && npm i', 'install', '/c/a/b'],
    ['NODE_ENV=dev npm ci', 'ci', '/c'],
    ['npm --prefix app ci', 'ci', '/c/app'],
    ['pnpm -C app install', 'install', '/c/app'],
    ['npm rebuild', 'change', '/c'],
    ['npx electron-rebuild', 'change', '/c'],
    ['npx expo install foo', 'change', '/c']
  ])('%s slips past nothing', (cmd, kind, dir) => {
    expect(installIn(cmd, '/c')).toMatchObject({ kind, dir })
  })
  it.each([
    'npm run build',
    'yarn build',
    'npm',
    'npm install -g pnpm',
    'git status',
    'npx vitest run',
    'yarn --version',
    'yarn -v',
    'git commit -m "npm ci"'
  ])('%s is not an install', (cmd) => expect(installIn(cmd, '/c')).toBeNull())
})

describe('installs in an agent copy', () => {
  let root: string
  let main: string
  let copy: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cove-af-'))
    main = join(root, 'proj')
    copy = join(root, 'proj', '.worktrees', 'wt-1')
    mkdirSync(join(main, 'node_modules', 'left-pad'), { recursive: true })
    writeFileSync(join(main, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1\n')
    writeFileSync(join(main, 'package-lock.json'), '{"v":1}')
    writeFileSync(join(main, 'package.json'), '{}')
    mkdirSync(copy, { recursive: true })
    writeFileSync(join(copy, 'package-lock.json'), '{"v":1}')
    writeFileSync(join(copy, 'package.json'), '{}')
    symlinkSync(join(main, 'node_modules'), join(copy, 'node_modules'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('a plain install with the same lockfile is not needed, and nothing changes', async () => {
    const why = await installBeforeShell('npm install', copy)
    expect(why).toMatch(/^Not needed/)
    expect(lstatSync(join(copy, 'node_modules')).isSymbolicLink()).toBe(true)
  })

  it('a different lockfile: the link becomes a clone, and the install runs into the copy', async () => {
    writeFileSync(join(copy, 'package-lock.json'), '{"v":2}')
    expect(sameLockfile(copy, main)).toBe(false)
    expect(await installBeforeShell('npm install', copy)).toBeNull()
    const nm = join(copy, 'node_modules')
    expect(lstatSync(nm).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(nm, 'left-pad', 'index.js'), 'utf8')).toBe('module.exports = 1\n')
    // The main checkout's own tree is untouched by writes into the clone.
    writeFileSync(join(nm, 'left-pad', 'index.js'), 'changed')
    expect(readFileSync(join(main, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe(
      'module.exports = 1\n'
    )
  })

  it('npm ci is turned into the advice to install into the clone', async () => {
    writeFileSync(join(copy, 'package-lock.json'), '{"v":2}')
    const why = await installBeforeShell('npm ci', copy)
    expect(why).toMatch(/instead of `ci`/)
    expect(existsSync(join(copy, 'node_modules', 'left-pad'))).toBe(true)
  })

  it('the clone fails: the link goes (a normal install fills a fresh folder), the main checkout is untouched', async () => {
    writeFileSync(join(copy, 'package-lock.json'), '{"v":2}')
    const why = await installBeforeShell('npm install', copy, async () => false)
    expect(why).toBeNull()
    expect(existsSync(join(copy, 'node_modules'))).toBe(false) // npm will create its own
    expect(existsSync(join(main, 'node_modules', 'left-pad', 'index.js'))).toBe(true)
    // npm ci after a failed clone runs as it always did (nothing to advise)
  })

  it('a dependency added to package.json by hand: the install runs (the lockfile alone matches)', async () => {
    writeFileSync(join(main, 'package.json'), '{"dependencies":{}}')
    writeFileSync(join(copy, 'package.json'), '{"dependencies":{"zod":"3"}}')
    expect(await installBeforeShell('npm install', copy)).toBeNull()
    expect(lstatSync(join(copy, 'node_modules')).isSymbolicLink()).toBe(false)
  })

  it('a chain that installs somewhere else in the copy still never writes through a link', async () => {
    mkdirSync(join(copy, 'app'))
    symlinkSync(join(main, 'node_modules'), join(copy, 'app', 'node_modules'))
    expect(await installBeforeShell('git pull && npm --prefix app ci', copy)).toMatch(
      /instead of `ci`/
    )
    expect(lstatSync(join(copy, 'app', 'node_modules')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(copy, 'node_modules')).isSymbolicLink()).toBe(false)
  })

  it('adding a package never writes through the link, even with the same lockfile', async () => {
    expect(await installBeforeShell('npm install zod', copy)).toBeNull()
    expect(lstatSync(join(copy, 'node_modules')).isSymbolicLink()).toBe(false)
    expect(await installBeforeShell('pnpm add zod', copy)).toBeNull()
  })

  it('two installs at once in one copy: one clone, both run into it, no half-made folder', async () => {
    writeFileSync(join(copy, 'package-lock.json'), '{"v":2}')
    let clones = 0
    const slowClone = async (from: string, to: string): Promise<boolean> => {
      clones++
      await new Promise((r) => setTimeout(r, 50))
      execFileSync('/bin/cp', ['-cR', from, to])
      return true
    }
    const [a, b] = await Promise.all([
      installBeforeShell('npm install', copy, slowClone),
      installBeforeShell('npm install --no-audit', copy, slowClone)
    ])
    expect([a, b]).toEqual([null, null])
    expect(clones).toBe(1)
    expect(lstatSync(join(copy, 'node_modules')).isSymbolicLink()).toBe(false)
    expect(existsSync(join(copy, 'node_modules', 'left-pad', 'index.js'))).toBe(true)
    expect(existsSync(join(copy, 'node_modules.superagent-clone'))).toBe(false)
  })

  it('a clone cut short last time (app quit mid-clone) is cleared before the next', async () => {
    mkdirSync(join(copy, 'node_modules.superagent-clone', 'junk'), { recursive: true })
    expect(await ownDependencies(join(copy, 'node_modules'))).toBe('cloned')
    expect(existsSync(join(copy, 'node_modules.superagent-clone'))).toBe(false)
    expect(existsSync(join(copy, 'node_modules', 'junk'))).toBe(false)
  })

  it('outside an agent copy nothing is done', async () => {
    expect(await installBeforeShell('npm ci', main)).toBeNull()
  })
})

describe('pruneBuildOutputs', () => {
  it('removes ignored build folders of a kept copy, never tracked ones or the link', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cove-pr-'))
    const copy = join(root, '.worktrees', 'wt-2')
    mkdirSync(copy, { recursive: true })
    const g = (...a: string[]): string =>
      execFileSync('git', ['-C', copy, ...a], { encoding: 'utf8' })
    g('init', '-q')
    writeFileSync(join(copy, '.gitignore'), 'out/\napp/dist/\napp/node_modules\n')
    mkdirSync(join(copy, 'build'))
    writeFileSync(join(copy, 'build', 'kept.txt'), 'tracked\n')
    g('add', '.')
    mkdirSync(join(copy, 'out'))
    writeFileSync(join(copy, 'out', 'a.js'), 'x')
    mkdirSync(join(copy, 'app', 'dist'), { recursive: true })
    writeFileSync(join(copy, 'app', 'dist', 'b.js'), 'x')
    mkdirSync(join(root, 'shared-nm'))
    symlinkSync(join(root, 'shared-nm'), join(copy, 'app', 'node_modules'))
    const removed = await pruneBuildOutputs(copy)
    expect(removed.sort()).toEqual(['app/dist', 'out'])
    expect(existsSync(join(copy, 'build', 'kept.txt'))).toBe(true)
    expect(existsSync(join(root, 'shared-nm'))).toBe(true)
    rmSync(root, { recursive: true, force: true })
  })
})
