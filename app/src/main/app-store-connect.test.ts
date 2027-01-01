import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPublicKey, generateKeyPairSync, verify } from 'crypto'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { gzipSync } from 'zlib'
import { AppleError, readApple, readP8, tokenFor, tryAppleKey, type AppleKey, type AppleWant } from './app-store-connect'

/** A stand-in for App Store Connect. The key is made here; nothing goes to Apple. */
const p256 = (): string =>
  generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const key: AppleKey = { keyId: 'MADEUP1234', issuerId: '00000000-1111-2222-3333-444444444444', pem: p256() }
const sha = (c: string): string => c.repeat(40)
const parse = (t: string): Record<string, unknown> => JSON.parse(Buffer.from(t, 'base64url').toString())

interface Run { sha: string; builds?: string[]; pr?: boolean; progress?: string }
interface Made { uploaded?: string; number?: string; version?: string; platform?: string; app?: string; internal?: string; external?: string; store?: string; processing?: string }
let world: {
  repos: Record<string, string[]>
  runs: Record<string, Run[]>
  builds: Record<string, Made>
  answer?: (url: URL) => Response | Error | null
  pageSize: number
  sameApp?: boolean
}
let asked: { url: URL; init: RequestInit }[]
const json = (o: unknown, status = 200): Response => new Response(JSON.stringify(o), { status })
const ref = (type: string, id: string): object => ({ data: { type, id } })

function apple(url: URL): Response {
  const page = (all: object[], included: object[]): Response => {
    const from = Number(url.searchParams.get('cursor') ?? 0)
    const next = from + world.pageSize
    const to = new URL(url)
    to.host = 'elsewhere.example'
    to.searchParams.set('cursor', String(next))
    return json({ data: all.slice(from, next), included, links: next < all.length ? { next: to.href } : {} })
  }
  if (url.pathname === '/v1/ciProducts')
    return page(
      Object.entries(world.repos).map(([id, repos]) => ({
        type: 'ciProducts', id,
        relationships: { app: ref('apps', world.sameApp ? 'app-p1' : `app-${id}`), primaryRepositories: { data: repos.map((r) => ({ type: 'scmRepositories', id: r })) } }
      })),
      Object.entries(world.repos).flatMap(([id, repos]) => [
        { type: 'apps', id: `app-${id}`, attributes: { name: `App ${id}` } },
        ...repos.map((r) => ({ type: 'scmRepositories', id: r, attributes: { ownerName: r.split('/')[0], repositoryName: r.split('/')[1] } }))
      ])
    )
  const runs = /^\/v1\/ciProducts\/([\w-]+)\/buildRuns$/.exec(url.pathname)
  if (runs)
    return page(
      (world.runs[runs[1]] ?? []).map((r, i) => ({
        type: 'ciBuildRuns', id: `r${i}`,
        attributes: { sourceCommit: { commitSha: r.sha }, isPullRequestBuild: !!r.pr, executionProgress: r.progress ?? 'COMPLETE' },
        relationships: { builds: { data: (r.builds ?? []).map((id) => ({ type: 'builds', id })) } }
      })), []
    )
  if (url.pathname === '/v1/builds') {
    const q = (n: string): string[] | undefined => url.searchParams.get(n)?.split(',')
    const all = Object.entries(world.builds).filter(
      ([id, b]) => (q('filter[id]')?.includes(id) ?? true) && (q('filter[version]')?.includes(b.number ?? '1') ?? true) && (q('filter[app]')?.includes(b.app ?? 'app-p1') ?? true)
    )
    return page(
      all.map(([id, b]) => ({
        type: 'builds', id,
        attributes: { version: b.number ?? '1', uploadedDate: b.uploaded ?? '2026-12-31T11:00:00Z', expired: false, processingState: b.processing ?? 'VALID' },
        relationships: { preReleaseVersion: ref('preReleaseVersions', id), buildBetaDetail: ref('buildBetaDetails', id), appStoreVersion: b.store ? ref('appStoreVersions', id) : { data: null } }
      })),
      all.flatMap(([id, b]) => [
        { type: 'preReleaseVersions', id, attributes: { version: b.version ?? '1.0.7', platform: b.platform ?? 'IOS' } },
        { type: 'buildBetaDetails', id, attributes: { internalBuildState: b.internal ?? 'IN_BETA_TESTING', externalBuildState: b.external ?? 'NOT_APPLICABLE' } },
        ...(b.store ? [{ type: 'appStoreVersions', id, attributes: { appVersionState: b.store } }] : [])
      ])
    )
  }
  return json({ errors: [] }, 404)
}

beforeEach(() => {
  asked = []
  world = { repos: { p1: ['someone/ios'] }, runs: {}, builds: {}, pageSize: 200 }
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    asked.push({ url: new URL(url), init })
    const own = world.answer?.(new URL(url))
    if (own instanceof Error) throw own
    return own ?? apple(new URL(url))
  })
})
afterEach(() => vi.unstubAllGlobals())
const want = (...rows: AppleWant['rows']): AppleWant[] => [{ repo: 'ios', slug: 'Someone/iOS', rows }]
const words = async (w: AppleWant[]): Promise<Record<string, string>> => {
  const a = (await readApple(key, w)).get('ios')
  return a === 'no-app' || !a ? { all: String(a) } : Object.fromEntries([...a].map(([s, x]) => [s[0], `${x.name ?? '-'}: ${x.word}`]))
}

describe('what goes to Apple', () => {
  it('only GET, only to Apple, each with a two minute token good for that one request', async () => {
    world.runs.p1 = [{ sha: sha('a'), builds: ['b1'] }]
    world.builds.b1 = {}
    await readApple(key, want({ sha: sha('a') }, { sha: sha('b'), titled: { number: 7, at: 0 } }))
    expect(asked).toHaveLength(4)
    const pub = createPublicKey(key.pem)
    const tokens = new Set<string>()
    for (const { url, init } of asked) {
      expect([url.protocol, url.host, url.port, init.method, init.redirect, init.body]).toEqual(['https:', 'api.appstoreconnect.apple.com', '', 'GET', 'error', undefined])
      const token = (init.headers as Record<string, string>).authorization.replace('Bearer ', '')
      tokens.add(token)
      const [head, body, sig] = token.split('.')
      expect(verify('sha256', Buffer.from(`${head}.${body}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))).toBe(true)
      expect(parse(head)).toEqual({ alg: 'ES256', kid: key.keyId, typ: 'JWT' })
      const b = parse(body) as { iss: string; aud: string; exp: number; iat: number; scope: string[] }
      expect([b.iss, b.aud, b.exp - b.iat]).toEqual([key.issuerId, 'appstoreconnect-v1', 120])
      const query = [...url.searchParams].filter(([k]) => !['limit', 'cursor', 'sort'].includes(k)).map(([k, v]) => `${k}=${v}`).join('&')
      expect(b.scope).toEqual([`GET ${url.pathname}?${query}`])
      expect(url.href + JSON.stringify(init)).not.toContain(key.pem.split('\n')[1])
    }
    expect(tokens.size).toBe(asked.length)
  })
  it('an individual key signs as "user", without an issuer', () => {
    const body = parse(tokenFor({ keyId: 'MADEUP1234', pem: key.pem }, 'GET /v1/apps', 0).split('.')[1])
    expect(body.sub).toBe('user')
    expect(body).not.toHaveProperty('iss')
  })
  it('a next page is fetched from Apple, wherever the answer points', async () => {
    world.pageSize = 1
    world.repos = { p0: ['someone/other'], p1: ['someone/ios'] }
    await tryAppleKey(key)
    expect(asked.map((a) => [a.url.host, a.url.searchParams.get('cursor')])).toEqual([
      ['api.appstoreconnect.apple.com', null], ['api.appstoreconnect.apple.com', '1']
    ])
  })
  it('an id that is no id never becomes part of an address', async () => {
    world.repos = { '../../v1/users': ['someone/ios'] }
    expect(await words(want({ sha: sha('a') }))).toEqual({ all: 'no-app' })
    expect(asked).toHaveLength(1)
  })
  it('takes P-256 keys only', () => {
    expect(readP8(key.pem)).toBeTruthy()
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    expect([readP8(rsa), readP8('hello'), readP8('')]).toEqual([null, null, null])
  })
})

describe('which build is whose', () => {
  const MADE = Date.parse('2026-12-31T10:00:00Z')
  it('by the commit its Xcode Cloud run was made from, never by its place or its day', async () => {
    world.runs.p1 = [
      { sha: sha('d'), builds: ['x'], pr: true },
      { sha: sha('c'), builds: [], progress: 'RUNNING' },
      { sha: sha('b'), builds: ['b2'] },
      { sha: sha('a'), builds: ['b1'] },
      { sha: sha('9'), builds: ['b0'] }
    ]
    world.builds = { x: { number: '5' }, b0: { number: '0' }, b1: { number: '1', external: 'IN_BETA_TESTING' }, b2: { number: '2', external: 'WAITING_FOR_BETA_REVIEW' } }
    expect(await words(want(...['a', 'b', 'c', 'd', 'e'].map((c) => ({ sha: sha(c) }))))).toEqual({
      a: '1.0.7 (1): With external testers',
      b: '1.0.7 (2): Waiting for Apple’s review',
      c: '-: Built, not at Apple yet',
      d: '-: Built, not found at Apple',
      e: '-: Built, not found at Apple'
    })
  })
  it('a number in the title counts only when one build of this app has it', async () => {
    world.builds = {
      one: { number: '271', version: '1.0.6' },
      ios: { number: '272' }, mac: { number: '272', platform: 'MAC_OS' },
      other: { number: '273', app: 'app-zz' }
    }
    expect(await words(want({ sha: sha('a'), titled: { number: 271, at: MADE } }, { sha: sha('b'), titled: { number: 272, at: MADE } }, { sha: sha('c'), titled: { number: 273, at: MADE } }))).toEqual({
      a: '1.0.6 (271): With internal testers',
      b: '-: Built, status not known', // two there with this number
      c: '-: Built, not found at Apple'
    })
  })
  /** Security review, 2026-12-31: "1.0 (5), Live on the App Store" on a build uploaded two years later. */
  it('an old build with the same number is not the new commit’s', async () => {
    const row = (version?: string): AppleWant[] => want({ sha: sha('a'), titled: { number: 5, at: MADE, ...(version ? { version } : {}) } })
    world.builds = { old: { number: '5', version: '1.0', uploaded: '2025-01-01T00:00:00Z', store: 'READY_FOR_DISTRIBUTION' } }
    expect(await words(row())).toEqual({ a: '-: Built, not found at Apple' })
    // Its own upload has come: that one, though the number is there twice.
    world.builds.new = { number: '5', version: '1.1.0' }
    expect(await words(row())).toEqual({ a: '1.1.0 (5): With internal testers' })
    expect(await words(row('1.1'))).toEqual({ a: '1.1.0 (5): With internal testers' })
    expect(await words(row('1.2'))).toEqual({ a: '-: Built, not found at Apple' })
  })
  /** Re-check, 2026-12-31. The match itself stays as strict as it was. */
  it('one that may be its own, but cannot be told: "not known", never "not found"', async () => {
    const row = (version?: string): AppleWant[] => want({ sha: sha('a'), titled: { number: 5, at: MADE, ...(version ? { version } : {}) } })
    const at = (minutes: number): string => new Date(MADE + minutes * 60_000).toISOString()
    const word = async (uploaded: string, w: AppleWant[]): Promise<string> => {
      world.builds = { x: { number: '5', version: '1.2', uploaded } }
      return (await words(w)).a.replace('-: Built, ', '')
    }
    // Uploaded a minute before the commit was made.
    expect(await word(at(-1), row('1.2'))).toBe('status not known')
    expect(await word(at(-1), row())).toBe('status not known')
    // Another version's: told by the title, or by being far older.
    expect(await word(at(-1), row('1.1'))).toBe('not found at Apple')
    expect(await word(at(-3 * 1440), row())).toBe('not found at Apple')
    // Months later, and the title names no version.
    expect(await word(at(90 * 1440), row())).toBe('status not known')
    expect(await word(at(90 * 1440), row('1.2'))).toBe('1.2 (5): With internal testers')
    expect(await word(at(10), row())).toBe('1.2 (5): With internal testers')
    // A run of another commit made it: that is known.
    world.runs.p1 = [{ sha: sha('b'), builds: ['x'] }]
    expect(await word(at(-1), row('1.2'))).toBe('not found at Apple')
  })
  it('a build Xcode Cloud made from another commit is not this one’s, whatever its number', async () => {
    world.runs.p1 = [{ sha: sha('b'), builds: ['x'] }]
    world.builds = { x: { number: '5' } }
    expect(await words(want({ sha: sha('a'), titled: { number: 5, at: MADE } }))).toEqual({ a: '-: Built, not found at Apple' })
    world.runs.p1 = [{ sha: sha('a'), builds: ['x'], pr: true }]
    expect(await words(want({ sha: sha('a'), titled: { number: 5, at: MADE } }))).toEqual({ a: '-: Built, not found at Apple' })
  })
  it('more runs than are read: "not known", for a commit in none of them and for a number a run could be behind', async () => {
    world.runs.p1 = Array.from({ length: 601 }, (_, i) => ({ sha: i.toString(16).padStart(40, '0'), builds: [`b${i}`] }))
    world.builds = { mac: { number: '5' } }
    const w = want({ sha: sha('a') }, { sha: sha('b'), titled: { number: 5, at: MADE } }, { sha: world.runs.p1[600].sha })
    expect(await words(w)).toEqual({ a: '-: Built, status not known', b: '-: Built, status not known', 0: '-: Built, status not known' })
    world.runs.p1.pop()
    expect(await words(w)).toEqual({ a: '-: Built, not found at Apple', b: '1.0.7 (5): With internal testers', 0: '-: Built, not found at Apple' })
  })
  it('another product makes builds of the same app: a number alone proves nothing', async () => {
    world.sameApp = true
    world.repos = { p1: ['someone/ios'], p2: ['someone/else'] }
    world.builds = { mac: { number: '5' } }
    expect(await words(want({ sha: sha('a'), titled: { number: 5, at: MADE } }))).toEqual({ a: '-: Built, status not known' })
  })
  it('a repository Apple has no product for is not matched to another one', async () => {
    world.repos = { p1: ['else/ios'], p2: ['someone/ios-tools'] }
    expect(await words(want({ sha: sha('a') }))).toEqual({ all: 'no-app' })
  })
})

describe('when Apple says no, or nothing', () => {
  it.each([
    ['refused', () => json({}, 401)], ['forbidden', () => json({}, 403)], ['silent', () => json({}, 429)], ['silent', () => json({}, 500)],
    ['silent', () => new Response('<html>')], ['silent', () => new Error('getaddrinfo ENOTFOUND')]
  ] as const)('%s', async (problem, answer) => {
    world.answer = answer
    const e = await readApple(key, want({ sha: sha('a') })).catch((x) => x)
    expect(e).toBeInstanceOf(AppleError)
    expect(e.problem).toBe(problem)
    expect(e.message).toBe(`App Store Connect: ${problem}`)
  })
  it('half an answer is none: nothing is called "not found" because one call failed', async () => {
    world.runs.p1 = [{ sha: sha('a'), builds: ['b1'] }]
    world.answer = (u) => (u.pathname === '/v1/builds' ? json({}, 500) : null)
    await expect(readApple(key, want({ sha: sha('a') }))).rejects.toMatchObject({ problem: 'silent' })
  })
})

/** Security review, 2026-12-31. Every endless answer here has a hard end of its own. */
describe('an answer that does not end', () => {
  const MB = 1 << 20
  afterEach(() => vi.useRealTimers())
  const ends = async (after: number, ask = (): Promise<unknown> => tryAppleKey(key)): Promise<void> => {
    let over: unknown = null
    const all = ask().catch((e) => (over = e))
    await vi.advanceTimersByTimeAsync(after - 100)
    expect(over).toBeNull()
    await vi.advanceTimersByTimeAsync(200)
    expect(over).toMatchObject({ problem: 'silent' })
    await all
  }
  it.each(['nothing after the headers', 'a byte a second'])('%s: ends at 15 seconds', async (how) => {
    vi.useFakeTimers()
    let left = 60
    let t: NodeJS.Timeout
    world.answer = () => new Response(new ReadableStream({
      cancel: () => clearInterval(t),
      start(c) {
        if (how === 'a byte a second') {
          t = setInterval(() => (left-- ? c.enqueue(new Uint8Array([32])) : (clearInterval(t), c.close())), 1000)
        }
      }
    }))
    await ends(15_000)
  })
  it.each([['a drip', 200, 15_000], ['a refusal whose body hangs', 401, 0]])('%s: the body is let go, so its connection closes', async (_w, status, after) => {
    vi.useFakeTimers()
    let left = 0
    world.answer = () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([32])), cancel: () => void left++ }), { status })
    const all = tryAppleKey(key).catch((e) => e.problem)
    await vi.advanceTimersByTimeAsync(after)
    expect(await all).toBe(status === 401 ? 'refused' : 'silent')
    expect(left).toBe(1)
  })
  it('many slow answers: all of them together end at 30 seconds', async () => {
    vi.useFakeTimers()
    world.pageSize = 1
    world.repos = { p0: ['someone/a'], p1: ['someone/b'], p2: ['someone/ios'] }
    const quick = globalThis.fetch
    vi.stubGlobal('fetch', async (u: URL, i: RequestInit) => (await new Promise((r) => setTimeout(r, 14_000)), quick(u, i)))
    await ends(30_000, () => readApple(key, want({ sha: sha('a') })))
    expect(asked.length).toBeLessThan(4)
  })
  it('is left at once when whoever asked is gone, and asks nothing more', async () => {
    const c = new AbortController()
    world.answer = () => new Response(new ReadableStream({}))
    const all = readApple(key, want({ sha: sha('a') }), c.signal)
    setTimeout(() => c.abort(), 10)
    await expect(all).rejects.toMatchObject({ problem: 'silent' })
    await expect(readApple(key, want({ sha: sha('a') }), c.signal)).rejects.toMatchObject({ problem: 'silent' })
    expect(asked).toHaveLength(1)
  })
  it('a long one is left at 8 MB, not read to its end', async () => {
    let given = 0
    world.answer = () => new Response(new ReadableStream({
      pull(c) {
        if (given >= 40 * MB) return c.close()
        given += MB
        c.enqueue(new Uint8Array(MB))
      }
    }))
    await expect(tryAppleKey(key)).rejects.toMatchObject({ problem: 'silent' })
    expect(given).toBeLessThan(12 * MB)
  })
  it('a small one that unpacks to a long one too', async () => {
    const packed = gzipSync(Buffer.alloc(40 * MB, 32))
    const server = createServer((_q, r) => void r.writeHead(200, { 'content-encoding': 'gzip' }).end(packed))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    vi.unstubAllGlobals()
    const real = globalThis.fetch
    let unpacked = 0
    vi.stubGlobal('fetch', async (_u: URL, i: RequestInit) => {
      const res = await real(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, i)
      return new Response(res.body!.pipeThrough(new TransformStream({ transform: (x: Uint8Array, c) => ((unpacked += x.byteLength), c.enqueue(x)) })))
    })
    await expect(tryAppleKey(key)).rejects.toMatchObject({ problem: 'silent' })
    server.closeAllConnections()
    server.close()
    expect(packed.length).toBeLessThan(MB)
    expect(unpacked).toBeGreaterThan(8 * MB)
    expect(unpacked).toBeLessThan(12 * MB)
  })
})
