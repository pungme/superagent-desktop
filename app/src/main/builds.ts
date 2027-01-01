/**
 * Reads what a project's Builds page shows (shared/builds.ts decides and says it): each repository's
 * releases, release runs, TestFlight builds and the changes in none of them. Read-only and in the
 * background: `buildsOf` answers at once from what is kept (kv `builds.<project>`, so the tab is there
 * at the first look after a restart too) and starts a new look when that is old.
 *
 * A repository without a local sign of shipping (a tag, a release workflow, an Apple project) costs no
 * `gh` call. GitHub's own main is asked for its tip, because nothing here fetches: a release cut on a
 * build machine would else leave its changes "waiting". A repository the person cannot push to (someone
 * else's, cloned to read) is not theirs to ship.
 */
import { ipcMain } from 'electron'
import { basename } from 'path'
import { execGit } from './git-read'
import { projectRepos } from './ship-facts'
import { archivesOf, askGh, githubSlug, looksApple, titledCommits } from './testflight-builds'
import { allProjects } from './dot-projects'
import { getWorkspacePath, kvGet, kvSet } from './store'
import { broadcastToWindows } from './util'
import { AppleError, readApple, type AppleKey } from './app-store-connect'
import { testflightBuilds } from '../shared/testflight-build'
import {
  appleRepos,
  buildsShown,
  repoBuilds,
  runToOpen,
  type Build,
  type BuildsPage,
  type GitCommit,
  type GithubJob,
  type GithubRelease,
  type GithubRun,
  type RepoBuilds
} from '../shared/builds'

const READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
/** How old the kept page may be: while something runs, after a look that failed or while a run waits to
 *  start, and else. */
const RUNNING_MS = 30_000
const RETRY_MS = 2 * 60_000
const IDLE_MS = 5 * 60_000
/** For the phone's list of projects, which it asks for every ten minutes. */
const LIST_MS = 8 * 60_000
const AT_ONCE = 3
/** Hundreds of new commits read from GitHub at most. */
const PAGES = 3

function git(repo: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execGit(
      'git',
      ['-C', repo, ...args],
      { timeout: 8000, maxBuffer: 4 << 20, env: READ_ENV },
      (err, out) => resolve(err ? null : out)
    )
  })
}

async function ask<T>(args: string[]): Promise<T | null> {
  const out = await askGh(['api', ...args])
  try {
    return out ? (JSON.parse(out) as T) : null
  } catch {
    return null
  }
}

async function baseOf(repo: string): Promise<string | null> {
  for (const b of ['origin/main', 'origin/master', 'main', 'master'])
    if ((await git(repo, ['rev-parse', '--verify', '-q', b])) !== null) return b
  return null
}

/** Workflow files that release: by their file name or their `name:`. */
async function releaseWorkflows(repo: string, base: string): Promise<string[]> {
  const files = ((await git(repo, ['ls-tree', '--name-only', base, '.github/workflows/'])) ?? '')
    .split('\n')
    .filter((f) => /\.ya?ml$/.test(f))
  const says = /release|publish|testflight|app[ -]?store/i
  const found: string[] = []
  for (const f of files) {
    const name = says.test(basename(f))
      ? f
      : /^name:\s*(.+)$/m.exec((await git(repo, ['show', `${base}:${f}`])) ?? '')?.[1]
    if (name && says.test(name)) found.push(basename(f))
  }
  return found.slice(0, 3)
}

async function commitsOf(repo: string, base: string): Promise<GitCommit[]> {
  const out = await git(repo, ['log', base, '-1000', '--format=%H%x1f%P%x1f%ct%x1f%s'])
  return (out ?? '').split('\n').flatMap((row) => {
    const [sha, parents, ct, title] = row.split('\x1f')
    return sha
      ? [{ sha, parents: parents.split(' ').filter(Boolean), at: Number(ct) * 1000, title }]
      : []
  })
}

const REPO_QUERY = `query($owner:String!,$name:String!,$ref:String!){
  repository(owner:$owner,name:$name){viewerPermission
    ref(qualifiedName:$ref){target{oid}}
    releases(first:20,orderBy:{field:CREATED_AT,direction:DESC}){nodes{
      tagName isPrerelease isDraft publishedAt url tagCommit{oid} releaseAssets(first:12){nodes{name}}}}
  }
}`
const HISTORY_QUERY = `query($owner:String!,$name:String!,$tip:GitObjectID!,$after:String){
  repository(owner:$owner,name:$name){object(oid:$tip){... on Commit{history(first:100,after:$after){
    pageInfo{hasNextPage endCursor}
    nodes{oid committedDate messageHeadline parents(first:3){nodes{oid}}}
  }}}}
}`

interface RepoAnswer {
  data: {
    repository: {
      viewerPermission: string | null
      ref: { target: { oid: string } } | null
      releases: {
        nodes: {
          tagName: string
          isPrerelease: boolean
          isDraft: boolean
          publishedAt: string | null
          url: string
          tagCommit: { oid: string } | null
          releaseAssets: { nodes: { name: string }[] }
        }[]
      }
    }
  }
}

const graphql = (query: string, vars: Record<string, string>): string[] => [
  'graphql',
  '-f',
  `query=${query}`,
  ...Object.entries(vars).flatMap(([k, v]) => ['-f', `${k}=${v}`])
]

interface NewCommits {
  pageInfo?: { hasNextPage: boolean; endCursor: string | null }
  nodes: {
    oid: string
    committedDate: string
    messageHeadline: string
    parents: { nodes: { oid: string }[] }
  }[]
}

/** Commits of GitHub's main this checkout has not fetched; `whole`: all of them, down to ones it has. */
async function newerCommits(
  repo: string,
  owner: string,
  name: string,
  tip: string,
  have: Set<string>
): Promise<{ commits: GitCommit[]; whole: boolean }> {
  const found = new Map<string, GitCommit>()
  let after: string | null = null
  for (let page = 0; page < PAGES; page++) {
    const a: { data?: { repository?: { object?: { history?: NewCommits } } } } | null = await ask(
      graphql(HISTORY_QUERY, { owner, name, tip, ...(after ? { after } : {}) })
    )
    const h = a?.data?.repository?.object?.history
    if (!h?.nodes) break
    for (const c of h.nodes)
      if (!have.has(c.oid))
        found.set(c.oid, {
          sha: c.oid,
          parents: c.parents.nodes.map((p) => p.oid),
          at: Date.parse(c.committedDate),
          title: c.messageHeadline
        })
    const commits = [...found.values()]
    const loose = commits.flatMap((c) => c.parents).filter((p) => !found.has(p) && !have.has(p))
    // `have` ends a thousand commits back, so a parent it lacks may still be here.
    if (found.has(tip) && (!loose.length || (await git(repo, ['rev-list', '--no-walk', ...loose]))))
      return { commits, whole: true }
    after = h.pageInfo?.hasNextPage ? h.pageInfo.endCursor : null
    if (!after) break
  }
  return { commits: [...found.values()], whole: false }
}

async function runsOf(slug: string, workflows: string[]): Promise<GithubRun[] | null> {
  const all: GithubRun[] = []
  for (const w of workflows) {
    const a = await ask<{
      workflow_runs: {
        id: number
        status: string
        conclusion: string | null
        head_sha: string
        display_title: string
        event: string
        run_started_at: string
        updated_at: string
        html_url: string
      }[]
    }>([`repos/${slug}/actions/workflows/${encodeURIComponent(w)}/runs?per_page=30`])
    if (!a?.workflow_runs) return null
    for (const r of a.workflow_runs)
      if (!/^pull_request/.test(r.event))
        all.push({
          id: r.id,
          status: r.status,
          conclusion: r.conclusion,
          sha: r.head_sha,
          title: r.display_title ?? '',
          startedAt: Date.parse(r.run_started_at),
          updatedAt: Date.parse(r.updated_at),
          url: r.html_url
        })
  }
  return all.sort((a, b) => b.startedAt - a.startedAt)
}

/** Without GitHub: version tags, in a repository the person has worked in. */
async function taggedReleases(repo: string): Promise<GithubRelease[]> {
  const me = (await git(repo, ['config', '--get', 'user.email']))?.trim()
  if (!me) return []
  if (!(await git(repo, ['log', '-1', '-F', `--author=${me}`, '--format=%H']))?.trim()) return []
  const out = await git(repo, [
    'for-each-ref',
    '--sort=-creatordate',
    '--count=40',
    '--format=%(refname:short)%09%(creatordate:unix)%09%(objectname)%09%(*objectname)',
    'refs/tags'
  ])
  return (out ?? '').split('\n').flatMap((l) => {
    const [tag, at, sha, peeled] = l.split('\t')
    return /^v?\d+\.\d+/.test(tag ?? '')
      ? [{ tag, prerelease: /-/.test(tag), at: Number(at) * 1000, sha: peeled || sha, assets: [] }]
      : []
  })
}

/** One repository: its part of the page (null: it ships nothing), and whether that is the whole truth:
 *  GitHub had nothing to say, or answered everything asked. */
export async function readRepo(
  repo: string,
  now = Date.now()
): Promise<{ builds: RepoBuilds | null; checked: boolean }> {
  const none = { builds: null, checked: true }
  const base = await baseOf(repo)
  if (!base) return none
  const [tags, workflows, apple, titled] = await Promise.all([
    git(repo, ['tag', '--list']),
    releaseWorkflows(repo, base),
    looksApple(repo, base),
    titledCommits(repo, base)
  ])
  if (!tags?.trim() && !workflows.length && !apple && !titled.length) return none
  let commits = await commitsOf(repo, base)
  if (!commits.length) return none

  const slug = await githubSlug(repo)
  const [owner, name] = slug?.split('/') ?? []
  const branch = base.replace(/^origin\//, '')
  const answer = slug
    ? (await ask<RepoAnswer>(graphql(REPO_QUERY, { owner, name, ref: `refs/heads/${branch}` })))
        ?.data?.repository
    : undefined
  if (answer && !/^(ADMIN|MAINTAIN|WRITE)$/.test(answer.viewerPermission ?? '')) return none

  let checked = !!answer || !slug
  let releases: GithubRelease[]
  let runs: GithubRun[] = []
  if (answer) {
    const tip = answer.ref?.target.oid
    const have = new Set(commits.map((c) => c.sha))
    if (tip && !have.has(tip)) {
      const newer = await newerCommits(repo, owner, name, tip, have)
      if (!newer.whole) checked = false
      commits = [...newer.commits, ...commits]
    }
    releases = answer.releases.nodes.flatMap((r) =>
      r.isDraft || !r.publishedAt || !r.tagCommit
        ? []
        : [
            {
              tag: r.tagName,
              prerelease: r.isPrerelease,
              at: Date.parse(r.publishedAt),
              sha: r.tagCommit.oid,
              url: r.url,
              assets: r.releaseAssets.nodes.map((a) => a.name)
            }
          ]
    )
    const got = workflows.length ? await runsOf(slug!, workflows) : []
    if (!got) checked = false
    runs = got ?? []
  } else releases = await taggedReleases(repo)

  let jobs: GithubJob[] | undefined
  const open = runToOpen(runs)
  if (open)
    jobs = (await ask<{ jobs: GithubJob[] }>([`repos/${slug}/actions/runs/${open.id}/jobs`]))?.jobs

  const asked =
    answer && (apple || titled.length) ? await archivesOf(slug!, commits[0].sha, now) : null
  if (asked && !asked.ok) checked = false
  return {
    checked,
    builds: repoBuilds({
      repo: basename(repo),
      commits,
      releases,
      runs,
      jobs,
      ...(apple || titled.length
        ? {
            testflight: testflightBuilds({
              commits,
              titled,
              archives: asked?.archives ?? new Map(),
              asked: asked?.ok ?? false,
              now
            }),
            archives: asked?.runs
          }
        : {})
    })
  }
}

/**
 * A look at every repository. One GitHub did not answer about keeps what it had, so an hour offline
 * neither empties the page nor takes the tab away.
 */
export async function readProject(
  path: string,
  had: BuildsPage | null,
  now = Date.now()
): Promise<BuildsPage> {
  const repos = projectRepos(path)
  const rows: (RepoBuilds | null)[] = []
  // A page from before `answered`, once checked: every repository was answered about.
  const answered = new Set(had?.answered ?? (had?.checkedAt ? repos.map((r) => basename(r)) : []))
  let checked = true
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < repos.length) {
      const i = next++
      const r = await readRepo(repos[i], now)
      const name = basename(repos[i])
      const old = had?.repos.find((x) => x.repo === name) ?? null
      if (r.checked) {
        answered.add(name)
        rows[i] = r.builds
        continue
      }
      checked = false
      // What GitHub once said stays, "ships nothing" too; else the best guess there is.
      rows[i] = answered.has(name) ? old : (r.builds ?? old)
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, repos.length) }, worker))
  const newest = (r: RepoBuilds): number => r.running?.startedAt ?? r.past[0]?.at ?? 0
  const checkedAt = checked ? now : had?.checkedAt
  return {
    repos: rows.filter((r): r is RepoBuilds => !!r).sort((a, b) => newest(b) - newest(a)),
    at: now,
    checked,
    answered: [...answered],
    ...(checkedAt ? { checkedAt } : {})
  }
}

// --- where they stand at Apple ----------------------------------------------

/** The project's App Store Connect key (apple-key.ts hands this in); 'locked': there may be one. */
let appleKeyOf: (workspaceId: string) => AppleKey | null | 'locked' = () => null
export function setAppleKeySource(fn: typeof appleKeyOf): void {
  appleKeyOf = fn
}
/** A page looked at every half minute (a release runs) does not ask Apple as often. */
const APPLE_MS = 2 * 60_000

const eachRow = (r: RepoBuilds, to: (b: Build) => Build): RepoBuilds => ({
  ...r,
  out: r.out.map(to),
  past: r.past.map(to)
})
function bare(page: BuildsPage): BuildsPage {
  const { apple: _a, ...rest } = page
  return {
    ...rest,
    repos: page.repos.map(({ noApp: _n, ...r }) =>
      eachRow(r, ({ apple: _s, ...b }) => b)
    )
  }
}

/**
 * The page with the status at Apple of its TestFlight rows. Without an answer the rows keep what they had,
 * and `apple.checkedAt` says from when; a row that is new since then has none, so it reads "Built".
 * `first` gets the page as it is before Apple is asked, which may take half a minute.
 */
export async function withApple(
  page: BuildsPage,
  had: BuildsPage | null,
  path: string,
  key: AppleKey | null | 'locked',
  now = Date.now(),
  how: { signal?: AbortSignal; first?: (page: BuildsPage) => void } = {}
): Promise<BuildsPage> {
  const plain = bare(page)
  const mine = appleRepos(plain)
  // Without the Keychain nobody can say whether there is a key: only a page that had one says so.
  if (!key || !mine.length || (key === 'locked' && !had?.apple)) return plain
  const before = new Map(
    (had?.apple ? had.repos : []).map((r) => [
      r.repo,
      { noApp: r.noApp, rows: new Map([...r.out, ...r.past].map((b) => [b.sha, b.apple])) }
    ])
  )
  const isRow = (b: Build): boolean => b.channel === 'testflight' && b.state !== 'failed'
  const keep = (): RepoBuilds[] =>
    plain.repos.map((r) => {
      const old = before.get(r.repo)
      const rows = eachRow(r, (b) => {
        const apple = isRow(b) ? old?.rows.get(b.sha) : undefined
        return apple ? { ...b, apple } : b
      })
      return old?.noApp ? { ...rows, noApp: true } : rows
    })
  const last = had?.apple
  const missing = mine.some((r) => {
    const old = before.get(r.repo)
    return !old || (!old.noApp && r.past.some((b) => isRow(b) && !old.rows.get(b.sha)))
  })
  if (last?.ok && !last.asking && now - last.at < APPLE_MS && now >= last.at && !missing)
    return { ...plain, repos: keep(), apple: last }
  try {
    if (key === 'locked') throw new AppleError('locked')
    how.first?.({ ...plain, repos: keep(), apple: last ?? { at: now, ok: true, asking: true } })
    const paths = new Map(projectRepos(path).map((p) => [basename(p), p]))
    const said = await readApple(
      key,
      await Promise.all(
        mine.map(async (r) => ({
          repo: r.repo,
          slug: paths.has(r.repo) ? await githubSlug(paths.get(r.repo)!) : null,
          rows: [...new Map([...r.out, ...r.past].filter(isRow).map((b) => [b.sha, b])).values()]
        }))
      ),
      how.signal
    )
    return {
      ...plain,
      repos: plain.repos.map((r) => {
        const a = said.get(r.repo)
        if (!a) return r
        if (a === 'no-app') return { ...r, noApp: true }
        return eachRow(r, (b) => {
          const apple = isRow(b) ? a.get(b.sha) : undefined
          return apple ? { ...b, apple } : b
        })
      }),
      apple: { at: now, ok: true, checkedAt: now }
    }
  } catch (e) {
    return {
      ...plain,
      repos: keep(),
      apple: {
        at: now,
        ok: false,
        problem: e instanceof AppleError ? e.problem : 'silent',
        ...(last?.checkedAt ? { checkedAt: last.checkedAt } : {})
      }
    }
  }
}

// --- what is kept -----------------------------------------------------------

const pages = new Map<string, BuildsPage | null>()
/** A look under way. Only the one that is in `reading` may write what it found. */
interface Look {
  /** Ends when all is known. */
  whole: Promise<BuildsPage | null>
  /** GitHub's part is on the page. */
  github: Promise<void>
  stop: AbortController
}
const reading = new Map<string, Look>()
/** How long one who waits for the page (an agent's tool, the phone) waits for Apple after GitHub's part. */
const APPLE_WAIT_MS = 8_000

function kept(workspaceId: string): BuildsPage | null {
  if (!pages.has(workspaceId)) {
    let page: BuildsPage | null = null
    try {
      const p = JSON.parse(kvGet(`builds.${workspaceId}`) ?? 'null') as BuildsPage | null
      if (p && Array.isArray(p.repos)) page = p
    } catch {
      // Not ours, or from another version: the next look writes it anew.
    }
    pages.set(workspaceId, page)
  }
  return pages.get(workspaceId) ?? null
}

function old(p: BuildsPage | null, now: number): boolean {
  // `asking` and nobody asks: the app was quit meanwhile.
  if (!p || p.apple?.asking) return true
  const runs = p.repos.flatMap((r) => r.running ?? [])
  const soon = !p.checked || runs.length > 0 || p.apple?.ok === false
  const life = p.checked && runs.some((r) => !r.queued) ? RUNNING_MS : soon ? RETRY_MS : IDLE_MS
  return now - p.at >= life
}

const same = (a: BuildsPage | null, b: BuildsPage): boolean =>
  !!a &&
  a.checked === b.checked &&
  !!a.apple === !!b.apple &&
  a.apple?.problem === b.apple?.problem &&
  a.apple?.asking === b.apple?.asking &&
  JSON.stringify(a.repos) === JSON.stringify(b.repos)

function keepPage(workspaceId: string, page: BuildsPage): void {
  const was = kept(workspaceId)
  pages.set(workspaceId, page)
  kvSet(`builds.${workspaceId}`, JSON.stringify(page))
  if (!same(was, page)) broadcastToWindows('builds:changed', { workspaceId })
}

/** A new look now, or the one that is under way: GitHub's part goes on the page first, then Apple's. */
export function lookAtBuilds(workspaceId: string): Promise<BuildsPage | null> {
  return look(workspaceId)?.whole ?? Promise.resolve(null)
}

function look(workspaceId: string): Look | null {
  const going = reading.get(workspaceId)
  if (going) return going
  const path = getWorkspacePath(workspaceId)
  if (!path) return null
  const stop = new AbortController()
  let githubDone = (): void => undefined
  const github = new Promise<void>((done) => (githubDone = done))
  const mine = (): boolean => reading.get(workspaceId) === me
  const put = (page: BuildsPage): void => {
    if (mine()) keepPage(workspaceId, page)
  }
  const run = async (): Promise<BuildsPage | null> => {
    try {
      const had = kept(workspaceId)
      const read = await readProject(path, had)
      // The key was changed: the look that took this one's place asks with the new one.
      if (mine())
        put(
          await withApple(read, had, path, appleKeyOf(workspaceId), Date.now(), {
            signal: stop.signal,
            first: (page) => {
              put(page)
              githubDone()
            }
          })
        )
    } catch {
      // What is kept stays.
    }
    githubDone()
    if (!mine()) return reading.get(workspaceId)?.whole ?? kept(workspaceId)
    reading.delete(workspaceId)
    return kept(workspaceId)
  }
  // Started a moment later, so `me` is there and in `reading` before anything of it runs.
  const me: Look = { github, stop, whole: Promise.resolve().then(run) }
  reading.set(workspaceId, me)
  return me
}

/**
 * The key came, went or changed: a look that asks with the old one ends and writes nothing more, what the old
 * one said goes, and a new look starts. Waits for nobody.
 */
export function appleKeyChanged(workspaceId: string): void {
  reading.get(workspaceId)?.stop.abort()
  reading.delete(workspaceId)
  const had = kept(workspaceId)
  if (had) {
    const page = bare(had)
    const asks = !!appleKeyOf(workspaceId) && appleRepos(page).length > 0
    keepPage(workspaceId, {
      ...page,
      ...(asks ? { apple: { at: Date.now(), ok: true, asking: true as const } } : {})
    })
  }
  look(workspaceId)
}

/** What is known now; null before the first look ended. An old answer starts a new look behind it. */
export function buildsOf(workspaceId: string): BuildsPage | null {
  const page = kept(workspaceId)
  if (old(page, Date.now())) void lookAtBuilds(workspaceId)
  return page
}

/** For one who can wait (an agent's tool, the phone): the kept page while it is fresh, else a new look. */
export async function buildsNow(workspaceId: string): Promise<BuildsPage | null> {
  const page = kept(workspaceId)
  if (!old(page, Date.now())) return page
  const l = look(workspaceId)
  if (!l) return null
  let timer: NodeJS.Timeout | undefined
  const enough = l.github.then(
    () => new Promise<void>((done) => {
        timer = setTimeout(done, APPLE_WAIT_MS)
        timer.unref?.()
      })
  )
  await Promise.race([l.whole, enough])
  clearTimeout(timer)
  return kept(workspaceId)
}

let sweeping = false

/**
 * The projects that have the page, for the phone, which may never have had them open on this Mac. Those
 * never looked at or not lately are, one after another in the background, so one that starts or stops
 * shipping is noticed; one that shows no sign of shipping costs a few git reads.
 */
export function projectsWithBuilds(): { ids: string[]; looking: boolean } {
  const projects = allProjects().filter((p) => p.path && !/^(browser|computer)$/.test(p.kind))
  const due = (id: string): boolean => Date.now() - (kept(id)?.at ?? 0) >= LIST_MS
  const todo = projects.filter((p) => due(p.id)).sort((a, b) => +!!kept(a.id) - +!!kept(b.id))
  if (todo.length && !sweeping) {
    sweeping = true
    void (async () => {
      for (const p of todo) if (due(p.id)) await lookAtBuilds(p.id)
    })().finally(() => (sweeping = false))
  }
  return {
    ids: projects.filter((p) => buildsShown(kept(p.id))).map((p) => p.id),
    looking: sweeping
  }
}

export function registerBuildsIpc(): void {
  ipcMain.handle('builds:get', (_e, workspaceId: string) => buildsOf(String(workspaceId)))
}
