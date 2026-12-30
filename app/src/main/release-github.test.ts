import { readFileSync } from 'fs'
import { join } from 'path'
import { loadAll } from 'js-yaml'
import { beforeEach, describe, expect, it } from 'vitest'
import { depsHash } from '../../scripts/deps-key.mjs'
import {
  assertOpen,
  discardDraft,
  macFiles,
  makeDraft,
  publishDraft,
  uploadMac,
  uploadWindows,
  WINDOWS_FILES
} from '../../scripts/release-github.mjs'

interface Asset {
  name: string
  size: number
  state: string
  digest?: string
}
interface Release {
  id: number
  tag_name: string
  target_commitish: string
  draft: boolean
  prerelease: boolean
  author: { login: string }
  html_url: string
  assets: Asset[]
}

const VERSION = '2.1.38-beta.11'
const SHA = 'a'.repeat(40)
const at = { version: VERSION, sha: SHA }
const filesOf = (v: string): { name: string; size: number; sha256: string }[] =>
  macFiles(v).map((name, i) => ({ name, size: 100 + i, sha256: String(i).repeat(64) }))

let releases: Release[]
let latest: string
let calls: string[]
/** What an upload of this file leaves on GitHub, when not the file itself. */
let broken: Record<string, Partial<Asset>>

/** GitHub as far as the release script knows it. */
function gh(args: string[]): string {
  calls.push(args.join(' '))
  const field = (k: string): string | undefined =>
    args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1)
  if (args[0] === 'release' && args[1] === 'upload') {
    const r = releases.find((x) => x.tag_name === args[2])
    if (!r) throw new Error('release not found')
    for (const path of args.slice(3).filter((a) => a !== '--clobber')) {
      const name = path.split('/').pop()!
      const f = filesOf(r.tag_name.slice(1)).find((x) => x.name === name)
      r.assets = r.assets.filter((a) => a.name !== name)
      r.assets.push({
        name,
        size: f?.size ?? 5,
        state: 'uploaded',
        digest: `sha256:${f?.sha256 ?? 'w'}`,
        ...broken[name]
      })
    }
    return ''
  }
  const path = args
    .find((a) => a.startsWith('repos/'))!
    .replace('repos/{owner}/{repo}/releases', '')
  if (path.startsWith('?')) return JSON.stringify(releases)
  if (path === '/latest') return `${latest}\n`
  if (path === '') {
    const r: Release = {
      id: 77 + releases.length,
      tag_name: field('tag_name')!,
      target_commitish: field('target_commitish')!,
      draft: field('draft') === 'true',
      prerelease: field('prerelease') === 'true',
      author: { login: 'github-actions[bot]' },
      html_url: 'https://github.com/x',
      assets: []
    }
    releases.unshift(r)
    return JSON.stringify(r)
  }
  const r = releases.find((x) => `/${x.id}` === path)
  if (!r) throw new Error('gh: Not Found (HTTP 404)')
  if (args.includes('DELETE')) releases = releases.filter((x) => x !== r)
  if (args.includes('PATCH')) {
    r.draft = field('draft') === 'true'
    r.prerelease = field('prerelease') === 'true'
    if (field('make_latest') === 'true') latest = r.tag_name
  }
  return JSON.stringify(r)
}

const draft = (version = VERSION, inCi = true): number =>
  makeDraft(gh, { version, sha: SHA, notesFile: '/n.md', inCi })
const upload = (id: number, version = VERSION): void =>
  uploadMac(gh, id, {
    version,
    sha: SHA,
    paths: macFiles(version).map((f) => `dist/${f}`),
    files: filesOf(version)
  })

beforeEach(() => {
  releases = []
  latest = 'v2.1.37'
  calls = []
  broken = {}
})

describe('a release on GitHub', () => {
  it('waits as a draft and goes out whole, a beta never as latest', () => {
    const id = draft()
    upload(id)
    uploadWindows(gh, id, { ...at, pathOf: (n: string) => `dist/${n}` })
    expect(releases[0]).toMatchObject({ draft: true, prerelease: true, target_commitish: SHA })
    publishDraft(gh, id, { ...at, files: filesOf(VERSION) })
    expect(releases[0]).toMatchObject({ draft: false, prerelease: true })
    expect(releases[0].assets.map((a) => a.name).sort()).toEqual(
      [...macFiles(VERSION), ...WINDOWS_FILES].sort()
    )
    expect(latest).toBe('v2.1.37')
  })

  it('a stable version becomes latest', () => {
    const id = draft('2.1.38')
    upload(id, '2.1.38')
    publishDraft(gh, id, { version: '2.1.38', sha: SHA, files: filesOf('2.1.38') })
    expect(releases[0]).toMatchObject({ draft: false, prerelease: false })
    expect(latest).toBe('v2.1.38')
  })

  it('stays a draft when a file is missing, cut short, another one, or unknown', () => {
    const files = filesOf(VERSION)
    const tries: [RegExp, (r: Release) => void][] = [
      [/missing/, (r) => r.assets.pop()],
      [/not whole/, (r) => (r.assets[1].size = 3)],
      [/not whole/, (r) => (r.assets[1].state = 'starter')],
      [/not the file/, (r) => (r.assets[1].digest = 'sha256:other')],
      [/do not belong/, (r) => r.assets.push({ name: 'x.zip', size: 1, state: 'uploaded' })],
      [/is for/, (r) => (r.target_commitish = 'b'.repeat(40))]
    ]
    for (const [says, spoil] of tries) {
      const id = draft()
      upload(id)
      spoil(releases[0])
      expect(() => publishDraft(gh, id, { ...at, files })).toThrow(says)
      expect(releases[0].draft).toBe(true)
      expect(discardDraft(gh, id)).toBe('removed')
    }
    const id = draft()
    upload(id)
    expect(() => publishDraft(gh, id, { ...at, files: files.slice(1) })).toThrow(/wrong files/)
    expect(calls.some((c) => c.includes('PATCH'))).toBe(false)
  })

  it('an upload that arrives broken stops there', () => {
    broken['SuperAgent.dmg'] = { size: 1 }
    const id = draft()
    expect(() => upload(id)).toThrow(/SuperAgent.dmg is not whole/)
  })

  it('a connection lost right after going public: tried again, and a re-run only checks', () => {
    const id = draft()
    upload(id)
    const files = filesOf(VERSION)
    let down = 0
    const flaky = (args: string[]): string => {
      if (releases[0].draft === false && down-- > 0) throw new Error('HTTP 502')
      return gh(args)
    }
    down = 2
    let waits = 0
    expect(publishDraft(flaky, id, { ...at, files, wait: () => waits++ })).toBe('v2.1.37')
    expect(waits).toBe(2)

    releases[0].draft = true
    down = 9
    expect(() => publishDraft(flaky, id, { ...at, files })).toThrow(/502/)
    expect(releases[0].draft).toBe(false)
    calls = []
    expect(publishDraft(gh, id, { ...at, files })).toBe('v2.1.37')
    expect(calls.some((c) => c.includes('PATCH'))).toBe(false)
    // Public, but another commit or another file: still refused.
    expect(() => publishDraft(gh, id, { version: VERSION, sha: 'b'.repeat(40), files })).toThrow(
      /is for/
    )
    releases[0].assets[1].digest = 'sha256:other'
    expect(() => publishDraft(gh, id, { ...at, files })).toThrow(/not the file/)
  })

  it("Windows' feed goes up after the installer it names, also on a public release", () => {
    const id = draft()
    upload(id)
    publishDraft(gh, id, { ...at, files: filesOf(VERSION) })
    calls = []
    uploadWindows(gh, id, { ...at, pathOf: (n: string) => n })
    const ups = calls.filter((c) => c.startsWith('release upload'))
    expect(ups).toHaveLength(2)
    expect(ups[0]).not.toContain('latest.yml')
    expect(ups[1]).toContain('latest.yml')
  })

  it('a removed draft says to run everything again, before anything is built', () => {
    const id = draft()
    discardDraft(gh, id)
    expect(() => assertOpen(gh, id, { ...at, draft: true })).toThrow(/Re-run all jobs/)
    expect(discardDraft(gh, id)).toBe('gone')
    expect(() => assertOpen(gh, undefined, { ...at, draft: true })).toThrow()
  })

  it('discarding never touches a public release, nor hides that GitHub did not answer', () => {
    const id = draft()
    upload(id)
    publishDraft(gh, id, { ...at, files: filesOf(VERSION) })
    expect(discardDraft(gh, id)).toBe('public')
    expect(releases).toHaveLength(1)
    const down = (): string => {
      throw new Error('HTTP 502')
    }
    expect(() => discardDraft(down, id)).toThrow(/502/)
  })

  it("replaces a dead run's draft, never a person's", () => {
    const first = draft()
    const second = draft()
    expect(releases.map((r) => r.id)).toEqual([second])
    expect(first).toBeTruthy()
    releases[0].author.login = 'someone'
    expect(() => draft()).toThrow(/already a draft/)
    releases[0].author.login = 'github-actions[bot]'
    expect(() => draft(VERSION, false)).toThrow(/already a draft/)
  })
})

describe('the release workflow', () => {
  interface Step {
    name?: string
    run?: string
    uses?: string
    if?: string
    env?: Record<string, string>
  }
  interface Job {
    needs?: string | string[]
    if?: string
    permissions?: Record<string, string>
    steps: Step[]
  }
  const text = readFileSync(join(__dirname, '../../../.github/workflows/release.yml'), 'utf8')
  let flow = {} as { jobs: Record<string, Job>; permissions: Record<string, string> }
  loadAll(text, (d) => (flow = d as typeof flow))
  const jobs = flow.jobs
  const needs = (j: string): string[] => [jobs[j].needs ?? []].flat()
  const runs = (j: string): string => jobs[j].steps.map((s) => s.run ?? '').join('\n')

  /** GitHub's rule for a job without a status function in its `if`: every need succeeded. */
  function reached(failed: Set<string>): Set<string> {
    const ok = new Set<string>()
    const ran = new Set<string>()
    for (let again = true; again;) {
      again = false
      for (const j of Object.keys(jobs)) {
        if (ran.has(j) || !needs(j).every((n) => ok.has(n))) continue
        ran.add(j)
        if (!failed.has(j)) ok.add(j)
        again = true
      }
    }
    return ran
  }

  it('makes nothing public when any check, the build or the draft failed', () => {
    const guards = ['draft', 'typecheck', 'tests', 'mac']
    const open = ['publish', 'mirror', 'windows-beta']
    for (let n = 1; n < 1 << guards.length; n++) {
      const ran = reached(new Set(guards.filter((_, i) => n & (1 << i))))
      for (const j of open) expect(ran.has(j), `${j} with ${n}`).toBe(false)
    }
    const fine = reached(new Set(['windows']))
    expect(fine.has('publish') && fine.has('mirror')).toBe(true)
    expect(fine.has('windows-beta')).toBe(false)
  })

  it('only `discard` runs in spite of a failure, and only `publish` publishes', () => {
    for (const [name, j] of Object.entries(jobs)) {
      expect(/always|failure|cancelled/.test(j.if ?? ''), name).toBe(name === 'discard')
      expect(/release\.mjs publish/.test(runs(name)), name).toBe(name === 'publish')
      expect(/windows-beta|release\.mjs mirror/.test(runs(name)), name).toBe(
        name === 'mirror' || name === 'windows-beta'
      )
      expect(/npm run release|release\.mjs( all)?$/m.test(runs(name)), name).toBe(false)
    }
    // Word for word: `success() || …` or `!failure()` would open the gate as well.
    for (const j of ['publish', 'typecheck', 'tests', 'mac'])
      expect(jobs[j].if, j).toBe("needs.draft.outputs.skip != 'true'")
    expect(needs('publish').sort()).toEqual(['draft', 'mac', 'tests', 'typecheck'])
    expect(jobs.mirror.if).toBeUndefined()
    expect(needs('mirror')).toEqual(['publish'])
    expect(needs('discard').sort()).toEqual([...needs('publish'), 'publish', 'windows'].sort())
    expect(text).not.toContain('continue-on-error')
  })

  it('talks to releases only through the script, but for the link on the site', () => {
    for (const [name, j] of Object.entries(jobs))
      for (const s of j.steps) {
        const says = `${s.run ?? ''} ${s.uses ?? ''}`
        if (name === 'windows-beta')
          expect(s.run?.trim().split('\n')).toEqual([
            'gh release download "v$VERSION" --pattern SuperAgent-Setup.exe',
            'gh release upload windows-beta SuperAgent-Setup.exe --clobber'
          ])
        else expect(says, name).not.toMatch(/\bgh\b|api\.github|curl|action-gh-release/i)
      }
  })

  it('runs the whole suite and the typecheck, with nothing that skips them', () => {
    expect(jobs.tests.steps.map((s) => s.run)).toContain('npm test')
    expect(jobs.typecheck.steps.map((s) => s.run)).toContain('npm run typecheck')
    for (const j of ['tests', 'typecheck', 'mac', 'publish'])
      for (const s of jobs[j].steps) expect(s.if, `${j}: ${s.name ?? s.run}`).toBeUndefined()
  })

  it('stops the checks at once when the draft is of an earlier try', () => {
    expect((jobs.draft as { outputs?: object }).outputs).toMatchObject({
      attempt: '${{ github.run_attempt }}'
    })
    for (const j of ['tests', 'typecheck']) {
      const at = jobs[j].steps.findIndex((s) => s.env?.MADE_IN)
      expect(jobs[j].steps[at].env).toEqual({
        MADE_IN: '${{ needs.draft.outputs.attempt }}',
        THIS_TRY: '${{ github.run_attempt }}'
      })
      expect(at, j).toBe(1)
    }
  })

  it('installs the Mac app that is signed from scratch', () => {
    expect(jobs.mac.steps.map((s) => s.run)).toContain('npm ci')
    for (const s of jobs.mac.steps) {
      expect(s.uses ?? '').not.toContain('app-deps')
      expect(JSON.stringify(s)).not.toContain('node_modules')
    }
  })

  it("keeps Apple's secrets in the one build step, and files out of artifacts and caches", () => {
    for (const [name, j] of Object.entries(jobs))
      for (const s of j.steps) {
        const apple = /MAC_CERT|secrets\.APPLE/.test(JSON.stringify(s.env ?? {}))
        expect(apple, name).toBe(s.run === 'node scripts/release.mjs build')
        expect(s.uses ?? '').not.toMatch(/artifact/)
      }
    expect(flow.permissions).toEqual({ contents: 'read' })
    expect(jobs.tests.permissions).toBeUndefined()
    expect(jobs.typecheck.permissions).toBeUndefined()
  })
})

describe('the key of the modules cache', () => {
  const lock = (version: string, zod = '4.4.3'): string =>
    JSON.stringify({
      name: 'superagent',
      version,
      packages: {
        '': { version, dependencies: { zod: '^4' } },
        'node_modules/zod': { version: zod }
      }
    })
  const pkg = (post: string): string => JSON.stringify({ scripts: { postinstall: post } })

  it("stays over a release and changes with a package, the lockfile's ranges or the install scripts", () => {
    const base = depsHash(lock('1.0.0'), pkg('a'), 'x\n')
    expect(depsHash(lock('1.0.1'), pkg('a'), 'x\r\n')).toBe(base)
    expect(depsHash(lock('1.0.0', '4.4.4'), pkg('a'), 'x\n')).not.toBe(base)
    expect(depsHash(lock('1.0.0'), pkg('b'), 'x\n')).not.toBe(base)
    expect(depsHash(lock('1.0.0'), pkg('a'), 'y\n')).not.toBe(base)
  })
})
