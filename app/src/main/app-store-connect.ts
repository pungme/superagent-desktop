/**
 * Reads where builds stand at App Store Connect, with the person's own API key (apple-key.ts keeps it).
 *
 * The key signs here, in the main process, and goes nowhere. Each request gets a token of its own: it ends
 * after two minutes and carries Apple's `scope` claim with that one GET, so it is good for nothing else
 * ("Generating Tokens for API Requests"). Only GET, only to HOST, no redirects. Errors are one of four
 * words, never what was sent or answered.
 *
 * A build belongs to a commit when the Xcode Cloud run Apple lists for that commit made it, in the product
 * whose repository is this one. A build uploaded from a Mac has no run: there the number in the commit's
 * title decides, and only when exactly one build of the app has it.
 */
import { createPrivateKey, sign, type KeyObject } from 'crypto'
import {
  appleRow,
  notAtApple,
  type AppleFacts,
  type AppleProblem,
  type AppleStatus
} from '../shared/apple-builds'

export interface AppleKey {
  keyId: string
  /** A team key's. An individual key has none. */
  issuerId?: string
  /** The .p8 file's text. */
  pem: string
}

const HOST = 'api.appstoreconnect.apple.com'
const TOKEN_S = 120
const WAIT_MS = 15_000
const ANSWER_MAX = 8 << 20
/** Pages of 200. */
const PAGES = 3
const IDS_AT_ONCE = 50

export class AppleError extends Error {
  constructor(readonly problem: AppleProblem) {
    super(`App Store Connect: ${problem}`)
  }
}

/** The .p8 as a key, or null when it is not one Apple gives out (P-256). */
export function readP8(pem: string): KeyObject | null {
  try {
    const k = createPrivateKey(pem)
    return k.asymmetricKeyType === 'ec' && k.asymmetricKeyDetails?.namedCurve === 'prime256v1'
      ? k
      : null
  } catch {
    return null
  }
}

const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url')

/** Good for `request` ("GET /v1/apps?filter[platform]=IOS") alone. */
export function tokenFor(key: AppleKey, request: string, now: number): string {
  const p8 = readP8(key.pem)
  if (!p8) throw new AppleError('refused')
  // A little back: a Mac whose clock runs ahead would sign a token from the future.
  const iat = Math.floor(now / 1000) - 30
  const text = `${b64({ alg: 'ES256', kid: key.keyId, typ: 'JWT' })}.${b64({
    ...(key.issuerId ? { iss: key.issuerId } : { sub: 'user' }),
    iat,
    exp: iat + TOKEN_S,
    aud: 'appstoreconnect-v1',
    scope: [request]
  })}`
  const sig = sign('sha256', Buffer.from(text), { key: p8, dsaEncoding: 'ieee-p1363' })
  return `${text}.${sig.toString('base64url')}`
}

interface Thing {
  type: string
  id: string
  attributes?: Record<string, unknown>
  relationships?: Record<string, { data?: Ref | Ref[] | null }>
}
type Ref = { type: string; id: string }
interface Answer {
  data?: Thing[]
  included?: Thing[]
  links?: { next?: string }
}

type Query = Record<string, string>

async function get(key: AppleKey, path: string, query: Query, page: Query): Promise<Answer> {
  // Apple leaves limit, cursor and sort out when it compares a request with the token's scope.
  const words = Object.entries(query).map(([k, v]) => `${k}=${v}`)
  const url = new URL(`https://${HOST}${path}`)
  for (const [k, v] of [...Object.entries(query), ...Object.entries(page)])
    url.searchParams.set(k, v)
  if (url.host !== HOST || url.pathname !== path) throw new AppleError('silent')
  const token = tokenFor(key, `GET ${path}?${words.join('&')}`, Date.now())
  let status: number
  let text: string
  try {
    const res = await globalThis.fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(WAIT_MS)
    })
    status = res.status
    text = await res.text()
  } catch {
    throw new AppleError('silent')
  }
  if (status === 401) throw new AppleError('refused')
  if (status === 403) throw new AppleError('forbidden')
  if (status !== 200 || text.length > ANSWER_MAX) throw new AppleError('silent')
  try {
    const a = JSON.parse(text) as Answer
    if (Array.isArray(a?.data)) return a
  } catch {
    // Not the answer asked for: below.
  }
  throw new AppleError('silent')
}

/** Every page, up to `PAGES`, or until `enough`. `whole`: there are no more. */
async function list(
  key: AppleKey,
  path: string,
  query: Query,
  sort: Query = {},
  enough?: (so: Thing[]) => boolean
): Promise<{ data: Thing[]; included: Map<string, Thing>; whole: boolean }> {
  const data: Thing[] = []
  const included = new Map<string, Thing>()
  let cursor: string | null = null
  for (let n = 0; n < PAGES; n++) {
    const a = await get(key, path, query, {
      ...sort,
      limit: '200',
      ...(cursor ? { cursor } : {})
    })
    data.push(...a.data!)
    for (const t of a.included ?? []) included.set(`${t.type}/${t.id}`, t)
    // Only the cursor is taken from the answer: the address stays ours.
    cursor = a.links?.next ? cursorOf(a.links.next) : null
    if (!cursor) return { data, included, whole: true }
    if (enough?.(data)) break
  }
  return { data, included, whole: false }
}

function cursorOf(next: string): string | null {
  try {
    return new URL(next).searchParams.get('cursor')
  } catch {
    return null
  }
}

const refs = (t: Thing, name: string): Ref[] => {
  const d = t.relationships?.[name]?.data
  return Array.isArray(d) ? d : d ? [d] : []
}
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
/** An id goes into an address: only what Apple's look like. */
const isId = (id: string | undefined): id is string => /^[\w-]{1,100}$/.test(id ?? '')

interface Product {
  id: string
  appId?: string
  app: string
  /** "owner/name", in small letters. */
  repos: string[]
}

async function products(key: AppleKey): Promise<{ products: Product[]; whole: boolean }> {
  const a = await list(key, '/v1/ciProducts', {
    include: 'app,primaryRepositories',
    'fields[ciProducts]': 'app,primaryRepositories',
    'fields[apps]': 'name',
    'fields[scmRepositories]': 'ownerName,repositoryName'
  })
  const of = (r: Ref): Thing | undefined => a.included.get(`${r.type}/${r.id}`)
  return {
    whole: a.whole,
    products: a.data.flatMap((p) => {
      const [app] = refs(p, 'app')
      return isId(p.id)
        ? [
            {
              id: p.id,
              ...(isId(app?.id) ? { appId: app.id } : {}),
              app: str(app && of(app)?.attributes?.name) ?? 'App',
              repos: refs(p, 'primaryRepositories').flatMap((r) => {
                const x = of(r)?.attributes
                return x ? [`${x.ownerName}/${x.repositoryName}`.toLowerCase()] : []
              })
            }
          ]
        : []
    })
  }
}

/** Whether Apple takes this key for what the page reads. Throws an AppleError. */
export async function tryAppleKey(key: AppleKey): Promise<void> {
  await products(key)
}

const DETAILS: Query = {
  include: 'preReleaseVersion,buildBetaDetail,appStoreVersion',
  'fields[builds]':
    'version,uploadedDate,expired,processingState,preReleaseVersion,buildBetaDetail,appStoreVersion',
  'fields[preReleaseVersions]': 'version,platform',
  'fields[buildBetaDetails]': 'internalBuildState,externalBuildState',
  'fields[appStoreVersions]': 'appVersionState'
}

async function buildsBy(
  key: AppleKey,
  filter: Query,
  app: string
): Promise<Map<string, AppleFacts>> {
  const a = await list(key, '/v1/builds', { ...filter, ...DETAILS })
  // Half a list could make one of two builds with a number look like the only one.
  if (!a.whole) throw new AppleError('silent')
  const one = (t: Thing, name: string): Record<string, unknown> => {
    const [r] = refs(t, name)
    return (r && a.included.get(`${r.type}/${r.id}`)?.attributes) ?? {}
  }
  return new Map(
    a.data.map((b) => {
      const at = b.attributes ?? {}
      const pre = one(b, 'preReleaseVersion')
      const beta = one(b, 'buildBetaDetail')
      return [
        b.id,
        {
          app,
          platform: str(pre.platform),
          version: str(pre.version),
          number: str(at.version) ?? '?',
          uploadedAt: Date.parse(str(at.uploadedDate) ?? '') || 0,
          processing: str(at.processingState),
          expired: at.expired === true,
          internal: str(beta.internalBuildState),
          external: str(beta.externalBuildState),
          store: str(one(b, 'appStoreVersion').appVersionState)
        }
      ]
    })
  )
}

export interface AppleWant {
  repo: string
  /** "owner/name" on GitHub; null when it is not there. */
  slug: string | null
  rows: { sha: string; number?: number }[]
}

/** Per repository what is known of each commit; 'no-app': Apple has no Xcode Cloud product for it. */
export type AppleAnswer = Map<string, Map<string, AppleStatus> | 'no-app'>

/** Throws an AppleError when any part went unanswered: half an answer is none. */
export async function readApple(key: AppleKey, wants: AppleWant[]): Promise<AppleAnswer> {
  const known = await products(key)
  const out: AppleAnswer = new Map()
  for (const w of wants) {
    const mine = known.products.filter((p) => w.slug && p.repos.includes(w.slug.toLowerCase()))
    if (!mine.length) {
      if (!known.whole) throw new AppleError('silent')
      out.set(w.repo, 'no-app')
      continue
    }
    out.set(w.repo, await readRepoBuilds(key, mine, w.rows))
  }
  return out
}

async function readRepoBuilds(
  key: AppleKey,
  mine: Product[],
  rows: AppleWant['rows']
): Promise<Map<string, AppleStatus>> {
  const asked = new Set(rows.map((r) => r.sha))
  const found = new Map<string, AppleFacts[]>()
  const going = new Set<string>()
  const add = (sha: string, f: AppleFacts): void =>
    void found.set(sha, [...(found.get(sha) ?? []), f])
  const commitOf = (run: Thing): string | undefined =>
    str((run.attributes?.sourceCommit as { commitSha?: unknown } | undefined)?.commitSha)

  for (const p of mine) {
    const runs = await list(
      key,
      `/v1/ciProducts/${p.id}/buildRuns`,
      {
        include: 'builds',
        'fields[ciBuildRuns]': 'sourceCommit,isPullRequestBuild,executionProgress,builds',
        'fields[builds]': 'version'
      },
      { sort: '-number' },
      (so) => {
        const seen = new Set(so.map(commitOf))
        return rows.every((r) => seen.has(r.sha))
      }
    )
    const madeFrom = new Map<string, string>()
    for (const run of runs.data) {
      const sha = commitOf(run)
      if (!sha || !asked.has(sha) || run.attributes?.isPullRequestBuild === true) continue
      if (run.attributes?.executionProgress !== 'COMPLETE') going.add(sha)
      for (const b of refs(run, 'builds')) if (isId(b.id)) madeFrom.set(b.id, sha)
    }
    const ids = [...madeFrom.keys()]
    for (let i = 0; i < ids.length; i += IDS_AT_ONCE) {
      const some = await buildsBy(
        key,
        { 'filter[id]': ids.slice(i, i + IDS_AT_ONCE).join(',') },
        p.app
      )
      for (const [id, f] of some) if (madeFrom.has(id)) add(madeFrom.get(id)!, f)
    }
  }

  const numbered = rows.filter((r) => r.number != null && !found.has(r.sha))
  if (numbered.length) {
    const have: AppleFacts[] = []
    for (const p of mine)
      if (p.appId)
        have.push(
          ...(
            await buildsBy(
              key,
              {
                'filter[app]': p.appId,
                'filter[version]': [...new Set(numbered.map((r) => r.number))].join(',')
              },
              p.app
            )
          ).values()
        )
    for (const r of numbered) {
      const same = have.filter((f) => f.number === String(r.number))
      const twice = numbered.filter((x) => x.number === r.number).length > 1
      if (same.length === 1 && !twice) add(r.sha, same[0])
    }
  }
  return new Map(
    rows.map((r) => {
      const f = found.get(r.sha)
      return [r.sha, f ? appleRow(f) : notAtApple(going.has(r.sha))]
    })
  )
}
