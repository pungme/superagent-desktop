import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  BUSY_MS,
  derivedDataName,
  mainOf,
  seedBuildCaches,
  seedDerivedData,
  seedDerivedDataPath,
  warmDerivedData,
  workspacePathOf
} from './build-cache'

let tmp: string
let dd: string
let root: string

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'build-cache-')))
  dd = join(tmp, 'DerivedData')
  root = join(tmp, 'proj')
  mkdirSync(dd, { recursive: true })
  mkdirSync(join(root, 'App.xcodeproj'), { recursive: true })
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

const plist = (ws: string): string =>
  `<?xml version="1.0"?><plist version="1.0"><dict><key>WorkspacePath</key><string>${ws}</string></dict></plist>`

/** A DerivedData folder for `container`, built `ageMs` ago. */
function built(container: string, ageMs = 10 * 60_000, marker = 'x'): string {
  const dir = join(dd, derivedDataName(container))
  const db = join(dir, 'Build/Intermediates.noindex/XCBuildData')
  mkdirSync(db, { recursive: true })
  mkdirSync(join(dir, 'Build/Products'), { recursive: true })
  writeFileSync(join(db, 'build.db'), marker)
  writeFileSync(join(dir, 'info.plist'), plist(container))
  const t = (Date.now() - ageMs) / 1000
  utimesSync(join(db, 'build.db'), t, t)
  return dir
}

describe('derivedDataName', () => {
  it("is Xcode's name (a real folder on the user's Mac)", () => {
    expect(
      derivedDataName(
        '/Users/pungme/HOBBY/superagent/.worktrees/wt-mx25jr5k/superagent-ios/SuperAgent.xcodeproj'
      )
    ).toBe('SuperAgent-aknltalkeovznhgnjlanrqeciwze')
  })
})

describe('mainOf', () => {
  it('splits a copy path into the project root and the tail', () => {
    expect(mainOf('/p/.worktrees/wt-1/ios/App.xcodeproj')).toEqual({
      root: '/p',
      tail: 'ios/App.xcodeproj'
    })
    expect(mainOf('/p/ios/App.xcodeproj')).toBeNull()
  })
})

describe('warmDerivedData', () => {
  it("prefers the main checkout's, else the newest sibling, never one being built", () => {
    const copyC = join(root, '.worktrees/wt-new/App.xcodeproj')
    expect(warmDerivedData(copyC, dd)).toBeNull()
    const old = built(join(root, '.worktrees/wt-a/App.xcodeproj'), 60 * 60_000)
    const newer = built(join(root, '.worktrees/wt-b/App.xcodeproj'), 5 * 60_000)
    built(join(root, '.worktrees/wt-busy/App.xcodeproj'), BUSY_MS / 3)
    // Another project's folder with the same name is never taken.
    built(join(tmp, 'other/.worktrees/wt-z/App.xcodeproj'), 1 * 60_000 + BUSY_MS)
    expect(warmDerivedData(copyC, dd)).toBe(newer)
    expect(old).not.toBe(newer)
    const main = built(join(root, 'App.xcodeproj'), 2 * 60 * 60_000)
    expect(warmDerivedData(copyC, dd)).toBe(main)
  })
})

describe('seedDerivedData', () => {
  it("clones Build under the copy's own name and points info.plist at the copy", async () => {
    built(join(root, 'App.xcodeproj'), 10 * 60_000, 'main-db')
    const copy = join(root, '.worktrees/wt-c')
    mkdirSync(join(copy, 'App.xcodeproj'), { recursive: true })
    const made = await seedDerivedData(copy, dd)
    const want = join(dd, derivedDataName(join(copy, 'App.xcodeproj')))
    expect(made).toEqual([want])
    expect(
      readFileSync(join(want, 'Build/Intermediates.noindex/XCBuildData/build.db'), 'utf8')
    ).toBe('main-db')
    expect(workspacePathOf(want)).toBe(join(copy, 'App.xcodeproj'))
    // Never twice, never over what is there.
    expect(await seedDerivedData(copy, dd)).toEqual([])
  })

  it('seeds a generated project (not in git, not in the copy yet) by the path it will have', async () => {
    built(join(root, 'App.xcodeproj'), 10 * 60_000, 'main-db')
    const copy = join(root, '.worktrees/wt-gen')
    mkdirSync(copy, { recursive: true })
    expect(await seedDerivedData(copy, dd)).toEqual([])
    const want = join(dd, derivedDataName(join(copy, 'App.xcodeproj')))
    expect(await seedDerivedData(copy, dd, undefined, root)).toEqual([want])
    expect(workspacePathOf(want)).toBe(join(copy, 'App.xcodeproj'))
  })

  it('leaves nothing behind when the clone fails', async () => {
    built(join(root, 'App.xcodeproj'))
    const copy = join(root, '.worktrees/wt-d')
    mkdirSync(join(copy, 'App.xcodeproj'), { recursive: true })
    expect(await seedDerivedData(copy, dd, async () => false)).toEqual([])
    expect(existsSync(join(dd, derivedDataName(join(copy, 'App.xcodeproj'))))).toBe(false)
  })
})

describe('seedBuildCaches', () => {
  it('seeds .cache/tsc and loose tsbuildinfo files from the main checkout when no sibling has them, never over the copy own', async () => {
    mkdirSync(join(root, 'app/.cache/tsc'), { recursive: true })
    writeFileSync(join(root, 'app/.cache/tsc/node.tsbuildinfo'), 'a')
    writeFileSync(join(root, 'tsconfig.tsbuildinfo'), 'b')
    mkdirSync(join(root, 'web'), { recursive: true })
    writeFileSync(join(root, 'web/tsconfig.app.tsbuildinfo'), 'c')
    const copy = join(root, '.worktrees/wt-e')
    mkdirSync(join(copy, 'web'), { recursive: true })
    writeFileSync(join(copy, 'tsconfig.tsbuildinfo'), 'own')
    await seedBuildCaches(root, copy, undefined, dd)
    expect(readFileSync(join(copy, 'app/.cache/tsc/node.tsbuildinfo'), 'utf8')).toBe('a')
    expect(readFileSync(join(copy, 'tsconfig.tsbuildinfo'), 'utf8')).toBe('own')
    expect(readFileSync(join(copy, 'web/tsconfig.app.tsbuildinfo'), 'utf8')).toBe('c')
  })
})

describe('seedBuildCaches from a sibling copy', () => {
  it("takes the newest sibling's tsbuildinfo when the main checkout has none (repo and folder of repos)", async () => {
    const sib = (dir: string, text: string, ageS: number): void => {
      mkdirSync(join(dir, '.git'), { recursive: true })
      mkdirSync(join(dir, 'app/.cache/tsc'), { recursive: true })
      writeFileSync(join(dir, 'app/.cache/tsc/node.tsbuildinfo'), text)
      const t = Date.now() / 1000 - ageS
      utimesSync(join(dir, 'app/.cache/tsc'), t, t)
    }
    // A repo project: siblings in <main>/.worktrees.
    sib(join(root, '.worktrees/wt-old'), 'old', 600)
    sib(join(root, '.worktrees/wt-new'), 'new', 10)
    const copy = join(root, '.worktrees/wt-copy')
    mkdirSync(join(copy, '.git'), { recursive: true })
    await seedBuildCaches(root, copy, undefined, dd)
    expect(readFileSync(join(copy, 'app/.cache/tsc/node.tsbuildinfo'), 'utf8')).toBe('new')
    // A repo in a folder of repos: siblings in <folder>/.worktrees/<copy>/<repo>.
    const folder = join(tmp, 'set')
    const repo = join(folder, 'desk')
    mkdirSync(join(repo, '.git'), { recursive: true })
    sib(join(folder, '.worktrees/wt-a/desk'), 'set-sibling', 30)
    const copy2 = join(folder, '.worktrees/wt-b/desk')
    mkdirSync(copy2, { recursive: true })
    await seedBuildCaches(repo, copy2, undefined, dd)
    expect(readFileSync(join(copy2, 'app/.cache/tsc/node.tsbuildinfo'), 'utf8')).toBe('set-sibling')
  })
})

describe('seedDerivedDataPath', () => {
  it('fills a fresh -derivedDataPath from the warm folder of the same project', async () => {
    built(join(root, 'App.xcodeproj'), 10 * 60_000, 'warm')
    mkdirSync(join(dd, 'ModuleCache.noindex'), { recursive: true })
    writeFileSync(join(dd, 'ModuleCache.noindex/m.pcm'), 'pcm')
    const copy = join(root, '.worktrees/wt-f')
    mkdirSync(join(copy, 'App.xcodeproj'), { recursive: true })
    const out = join(tmp, 'rules-dd')
    const got = await seedDerivedDataPath(
      `xcodebuild -project App.xcodeproj -scheme App -destination 'generic/platform=iOS Simulator' -derivedDataPath ${out} build`,
      copy,
      dd
    )
    expect(got).toBe(out)
    expect(
      readFileSync(join(out, 'Build/Intermediates.noindex/XCBuildData/build.db'), 'utf8')
    ).toBe('warm')
    expect(readFileSync(join(out, 'ModuleCache.noindex/m.pcm'), 'utf8')).toBe('pcm')
    expect(workspacePathOf(out)).toBe(join(copy, 'App.xcodeproj'))
    // There now: left alone.
    expect(
      await seedDerivedDataPath(`xcodebuild -derivedDataPath ${out} build`, copy, dd)
    ).toBeNull()
  })

  it('follows cd, finds the one project, and ignores other commands', async () => {
    built(join(root, 'App.xcodeproj'))
    const copy = join(root, '.worktrees/wt-g')
    mkdirSync(join(copy, 'App.xcodeproj'), { recursive: true })
    expect(
      await seedDerivedDataPath(`cd ${copy} && xcodebuild -derivedDataPath dd2 build`, tmp, dd)
    ).toBe(join(copy, 'dd2'))
    expect(await seedDerivedDataPath('xcodebuild -scheme App build', copy, dd)).toBeNull()
    expect(await seedDerivedDataPath('echo -derivedDataPath x', copy, dd)).toBeNull()
  })
})
