import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPublicKey, generateKeyPairSync, verify } from 'crypto'
import { AppleError, readApple, readP8, tokenFor, tryAppleKey, type AppleKey, type AppleWant } from './app-store-connect'

/** A stand-in for App Store Connect. The key is made here; nothing goes to Apple. */
const p256 = (): string =>
  generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const key: AppleKey = { keyId: 'MADEUP1234', issuerId: '00000000-1111-2222-3333-444444444444', pem: p256() }
const sha = (c: string): string => c.repeat(40)
const parse = (t: string): Record<string, unknown> => JSON.parse(Buffer.from(t, 'base64url').toString())

interface Run { sha: string; builds?: string[]; pr?: boolean; progress?: string }
interface Made { number?: string; version?: string; platform?: string; app?: string; internal?: string; external?: string; store?: string; processing?: string }
let world: {
  repos: Record<string, string[]>
  runs: Record<string, Run[]>
  builds: Record<string, Made>
  answer?: (url: URL) => Response | Error | null
  pageSize: number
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
        relationships: { app: ref('apps', `app-${id}`), primaryRepositories: { data: repos.map((r) => ({ type: 'scmRepositories', id: r })) } }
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
        attributes: { version: b.number ?? '1', uploadedDate: '2026-12-31T11:00:00Z', expired: false, processingState: b.processing ?? 'VALID' },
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
    await readApple(key, want({ sha: sha('a') }, { sha: sha('b'), number: 7 }))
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
    expect(await words(want({ sha: sha('a'), number: 271 }, { sha: sha('b'), number: 272 }, { sha: sha('c'), number: 273 }))).toEqual({
      a: '1.0.6 (271): With internal testers',
      b: '-: Built, not found at Apple',
      c: '-: Built, not found at Apple'
    })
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
