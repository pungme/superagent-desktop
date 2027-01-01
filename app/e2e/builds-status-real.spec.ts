import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * The status of each build on the Builds page (shared/apple-builds.ts), on a clone of the real stores
 * (COVE_PERF_DATA) with a made-up iPhone app, a stand-in `gh` and a stand-in App Store Connect inside the
 * app's own process, which checks every token. The key is made here. Nothing goes to Apple. Pictures,
 * light and dark, in STATUS_SHOTS.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.STATUS_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and STATUS_SHOTS')

const NOW = Date.now()
const HOUR = 3_600_000
const iso = (ms: number): string => new Date(ms).toISOString()
const git = (cwd: string, at: number, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_DATE: iso(at), GIT_COMMITTER_DATE: iso(at) }
  }).trim()

const LONG =
  'Beat Board: a dragged beat keeps its place when the list scrolls under it, also with a very large script and three windows of it open'
/** Newest first; what App Store Connect says of each. null: it has no build of that commit. */
const BUILDS: [string, number, object | null][] = [
  [LONG, 1, { processingState: 'PROCESSING', internal: 'PROCESSING', external: 'PROCESSING' }],
  ['7e0fb53 for 1.0.7: images keep their size', 13, { internal: 'READY_FOR_BETA_TESTING', external: 'READY_FOR_BETA_SUBMISSION' }],
  ['Make-change-own-branch: smaller side panel', 29, { internal: 'IN_BETA_TESTING', external: 'WAITING_FOR_BETA_REVIEW' }],
  ['Mac: double-clicking a script window', 50, { internal: 'IN_BETA_TESTING', external: 'BETA_REJECTED' }],
  ['Version 1.0.7', 74, { internal: 'IN_BETA_TESTING', external: 'IN_BETA_TESTING' }],
  ['Merge: open scripts follow library changes', 98, null],
  ['Spelling fix for several open scripts', 100, { internal: 'IN_BETA_TESTING', external: 'IN_BETA_TESTING', store: 'WAITING_FOR_REVIEW' }],
  ['Keep floating photos clear of iPad windows', 104, { internal: 'IN_BETA_TESTING', external: 'BETA_APPROVED', store: 'READY_FOR_DISTRIBUTION' }],
  ['Pictures on iPad: keep the keyboard open', 2300, { expired: true, internal: 'EXPIRED', external: 'EXPIRED' }]
]

test('each build says where it stands, with and without a key', async () => {
  test.setTimeout(150_000)
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cove-status-')))
  const [data, home, fix, project, empty] = ['data', 'home', 'fix', 'superdraft', 'empty'].map((d) =>
    join(tmp, d)
  )
  const bin = join(home, '.local', 'bin')
  const repo = join(project, 'superdraft-swift')
  for (const d of [data, bin, fix, repo, empty, OUT!]) mkdirSync(d, { recursive: true })
  git(repo, NOW, 'init', '-q', '-b', 'main')
  git(repo, NOW, 'remote', 'add', 'origin', 'https://github.com/studio/superdraft-swift.git')
  writeFileSync(join(repo, 'project.yml'), 'name: App\n')
  git(repo, NOW, 'add', '-A')
  git(repo, NOW - 2400 * HOUR, 'commit', '-q', '-m', 'Start')
  const made = BUILDS.toReversed()
    .map(([title, hours, says]) => {
      git(repo, NOW - hours * HOUR, 'commit', '-q', '--allow-empty', '-m', title)
      return { sha: git(repo, NOW, 'rev-parse', 'HEAD'), at: NOW - hours * HOUR, says }
    })
    .reverse()
  const archive = (b: { sha: string; at: number }, status = 'COMPLETED', conclusion: string | null = 'SUCCESS'): object => ({
    oid: b.sha,
    checkSuites: {
      nodes: [
        {
          app: { slug: 'xcode-cloud' },
          checkRuns: {
            nodes: [
              {
                name: 'App | Default | Archive - iOS',
                status,
                conclusion,
                startedAt: iso(b.at),
                completedAt: conclusion ? iso(b.at + 6 * 60_000) : null,
                detailsUrl: 'https://appstoreconnect.apple.com/'
              }
            ]
          }
        }
      ]
    }
  })
  const github = (name: string, tip: string, nodes: object[], releases: object[] = [], runs: object[] = []): void =>
    writeFileSync(
      join(fix, `${name}.json`),
      JSON.stringify({
        history: { data: { repository: { object: { history: { pageInfo: { hasNextPage: false }, nodes } } } } },
        repo: { data: { repository: { viewerPermission: 'ADMIN', ref: { target: { oid: tip } }, releases: { nodes: releases } } } },
        runs: { workflow_runs: runs }
      })
    )
  github('superdraft-swift', made[0].sha, made.map((b) => archive(b)))
  // The other states a row or box can have: released, failed, being built.
  const studio = join(tmp, 'studio')
  const other = (name: string, file: string, titles: string[]): { sha: string; at: number }[] => {
    const d = join(studio, name)
    mkdirSync(dirname(join(d, file)), { recursive: true })
    git(d, NOW, 'init', '-q', '-b', 'main')
    git(d, NOW, 'remote', 'add', 'origin', `https://github.com/studio/${name}.git`)
    writeFileSync(join(d, file), 'name: Release\n')
    git(d, NOW, 'add', '-A')
    return titles.map((t, i) => {
      const at = NOW - (titles.length - 1 - i) * 26 * HOUR - 4 * 60_000
      git(d, at, 'commit', '-q', '--allow-empty', '-m', t)
      return { sha: git(d, NOW, 'rev-parse', 'HEAD'), at }
    })
  }
  const ios = other('desk-ios', 'project.yml', ['New onboarding', 'Bigger buttons', 'Dark icons'])
  github('desk-ios', ios[2].sha, [archive(ios[2], 'IN_PROGRESS', null), archive(ios[1], 'COMPLETED', 'FAILURE'), archive(ios[0])])
  const mac = other('desk-mac', '.github/workflows/release.yml', ['Release 2.0.0', 'Release 2.1.0-beta.1', 'Release 2.1.0-beta.2'])
  github('desk-mac', mac[2].sha, [], [['v2.1.0-beta.1', mac[1], true], ['v2.0.0', mac[0], false]].map(([tag, c, pre]) => ({
    tagName: tag, isPrerelease: pre, isDraft: false, publishedAt: iso((c as { at: number }).at), url: `https://github.com/studio/desk-mac/releases/tag/${tag}`,
    tagCommit: { oid: (c as { sha: string }).sha }, releaseAssets: { nodes: [{ name: 'Desk.dmg' }] }
  })), [{ id: 9, status: 'completed', conclusion: 'failure', head_sha: mac[2].sha, display_title: 'Release 2.1.0-beta.2', event: 'push', run_started_at: iso(mac[2].at), updated_at: iso(NOW), html_url: 'https://github.com/studio/desk-mac/actions/runs/9' }])
  for (const f of ['claude', 'codex', 'agy', 'gh']) {
    const gh = `#!${process.execPath}\nconst a = process.argv.join(' '), n = (a.match(/name=([\\w-]+)/) || a.match(/repos\\/studio\\/([\\w-]+)/) || [])[1]\nif (!n) process.exit(1)\nconst f = JSON.parse(require('fs').readFileSync(${JSON.stringify(fix)} + '/' + n + '.json', 'utf8'))\nconsole.log(JSON.stringify(a.includes('/jobs') ? { jobs: [] } : a.includes('/runs?') ? f.runs : a.includes('checkSuites') ? f.history : f.repo))\n`
    writeFileSync(join(bin, f), f === 'gh' ? gh : '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, f), 0o755)
  }
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  const p8 = join(fix, 'AuthKey_MADEUP1234.p8')
  writeFileSync(p8, pem)
  // Another key's file, which is only a link: nothing of it can go to the Trash.
  const link = join(fix, 'AuthKey_MADEUP5678.p8')
  symlinkSync(p8, link)

  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const ws = sql(
    "select id from workspaces where name = 'superagent' order by conductorChatId is null limit 1"
  )
  sql(`update chats set provider='claude', claudeSessionId=null, cwd=null;
    update chats set conductorClosedAt=1 where conductorParentId is not null and conductorClosedAt is null;
    update workspaces set path='${empty}';
    delete from conductor_watches; delete from routines; delete from queued_sends; delete from kv where key like 'builds.%';
    insert into workspaces (id, groupId, name, path, position, kind, spaceId) select 'e2e-draft', groupId, 'Draft app', '${project}', -1, 'app', spaceId from workspaces where id='${ws}';
    insert into workspaces (id, groupId, name, path, position, kind, spaceId) select 'e2e-second', groupId, 'Second app', '${project}', -1, 'app', spaceId from workspaces where id='${ws}';
    insert into workspaces (id, groupId, name, path, position, kind, spaceId) select 'e2e-desk', groupId, 'Desk app', '${studio}', -1, 'app', spaceId from workspaces where id='${ws}';`)

  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', '--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(tmp, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_AGY_BIN: join(bin, 'agy'),
      HOME: home,
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      NODE_ENV: 'production'
    }
  })
  const output: string[] = []
  for (const s of [app.process().stdout, app.process().stderr])
    s?.on('data', (d) => output.push(String(d)))
  try {
    // App Store Connect: refuses a token that is not signed by this key for this very request.
    await app.evaluate(
      ({ dialog }, w) => {
        const g = globalThis as unknown as { fetch: unknown; apple: { mode: string; bad: string[]; calls: number; since: number; p8: string } }
        const crypto = process.getBuiltinModule('crypto')
        g.apple = { mode: 'ok', bad: [], calls: 0, since: 0, p8: w.p8 }
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [g.apple.p8] })) as never
        const real = g.fetch as typeof fetch
        g.fetch = async (u: URL, init: RequestInit) => {
          const url = new URL(u)
          if (!url.host.endsWith('apple.com')) return real(u, init)
          g.apple.calls++
          // Takes the key, and then says nothing.
          if (g.apple.since++ > 0) while (g.apple.mode === 'slow') await new Promise((r) => setTimeout(r, 100))
          if (g.apple.mode === 'silent') throw new Error('offline')
          const say = (o: object, status = 200): Response => new Response(JSON.stringify(o), { status })
          if (g.apple.mode === 'refused') return say({ errors: [] }, 401)
          const [head, body, sig] = (init.headers as Record<string, string>).authorization.slice(7).split('.')
          const claims = JSON.parse(Buffer.from(body, 'base64url').toString())
          const good = crypto.verify('sha256', Buffer.from(`${head}.${body}`), { key: w.pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))
          if (!good || url.host !== 'api.appstoreconnect.apple.com' || init.method !== 'GET' || claims.exp - claims.iat !== 120 || !claims.scope[0].startsWith(`GET ${url.pathname}?`)) {
            g.apple.bad.push(url.pathname)
            return say({ errors: [] }, 401)
          }
          const link = (type: string, id: string): object => ({ data: { type, id } })
          if (url.pathname === '/v1/ciProducts')
            return say({
              data: [{ type: 'ciProducts', id: 'p', relationships: { app: link('apps', 'a'), primaryRepositories: { data: [{ type: 'scmRepositories', id: 's' }] } } }],
              included: [{ type: 'apps', id: 'a', attributes: { name: 'Superdraft' } }, { type: 'scmRepositories', id: 's', attributes: { ownerName: 'studio', repositoryName: 'superdraft-swift' } }]
            })
          const has = w.made.map((b, i) => ({ ...b, id: `b${i}`, n: String(231 - i) })).filter((b) => b.says)
          if (url.pathname.endsWith('/buildRuns'))
            return say({
              data: has.map((b) => ({ type: 'ciBuildRuns', id: `r${b.id}`, attributes: { sourceCommit: { commitSha: b.sha }, executionProgress: 'COMPLETE' }, relationships: { builds: { data: [{ type: 'builds', id: b.id }] } } }))
            })
          return say({
            data: has.map((b) => ({
              type: 'builds', id: b.id,
              attributes: { version: b.n, processingState: 'VALID', uploadedDate: new Date(b.at).toISOString(), ...b.says },
              relationships: { preReleaseVersion: link('preReleaseVersions', b.id), buildBetaDetail: link('buildBetaDetails', b.id), appStoreVersion: link('appStoreVersions', b.id) }
            })),
            included: has.flatMap((b) => {
              const s = b.says as Record<string, string>
              return [
                { type: 'preReleaseVersions', id: b.id, attributes: { version: '1.0.7', platform: 'IOS' } },
                { type: 'buildBetaDetails', id: b.id, attributes: { internalBuildState: s.internal, externalBuildState: s.external } },
                ...(s.store ? [{ type: 'appStoreVersions', id: b.id, attributes: { appVersionState: s.store } }] : [])
              ]
            })
          })
        }
      },
      { made, p8, pub: pair.publicKey.export({ type: 'spki', format: 'pem' }) as string }
    )
    const apple = (mode: string): Promise<void> =>
      app.evaluate((_e, m) => void Object.assign((globalThis as unknown as { apple: object }).apple, { mode: m, since: 0 }), mode)
    /** Main's clock goes on, so what it knows is old and it looks again. */
    const later = (min: number): Promise<void> =>
      app.evaluate((_e, m) => {
        const was = Date.now.bind(Date)
        Date.now = () => was() + m * 60_000
      }, min)

    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      for (const k of ['cove.onboarded', 'cove.connectionsOffered']) localStorage.setItem(k, '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows()[0].setSize(a, b), [w, h] as const)
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    // As in builds-real: the space the made-up projects are in.
    await page.evaluate(async (id) => {
      const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      for (const sp of st.spaces) {
        if ((await window.cove.storeTree()).flatMap((g) => g.workspaces).some((x) => x.id === id))
          return
        await window.cove.spacesSwitch(sp.id)
      }
    }, ws)
    const url = readFileSync(join(tmp, 'mcp-url.txt'), 'utf8').trim()
    const call = async (name: string, args: object): Promise<string> => {
      const res = await fetch(`${url}?ws=${ws}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
      })
      const t = await res.text()
      return JSON.parse(t.startsWith('{') ? t : t.split('\n').find((l) => l.startsWith('data: '))!.slice(6)).result.content[0].text
    }
    const panel = (): Locator => page.locator('[data-testid=builds-panel]:visible')
    /** Nothing cut: every name and status whole, nothing beside the panel, no two parts of a row on each other. */
    const whole = async (): Promise<void> => {
      const cut = await panel().evaluate((el) => {
        const out: string[] = []
        if (el.scrollWidth > el.clientWidth) out.push(`panel ${el.scrollWidth} > ${el.clientWidth}`)
        for (const row of el.querySelectorAll('.bx-row')) {
          const name = row.querySelector('.bx-name')!.getBoundingClientRect()
          const b = row.querySelector('.bx-name b')!.getBoundingClientRect()
          if (b.right > name.right + 1) out.push(`name: ${row.textContent}`)
          const parts = [...row.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width)
          parts.forEach((p, i) =>
            parts.slice(i + 1).forEach((q) => {
              if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1)
                out.push(`overlap: ${row.textContent}`)
            })
          )
          const st = row.querySelector<HTMLElement>('.bx-status')!
          if (st.scrollWidth > st.clientWidth + 1) out.push(`status: ${st.textContent}`)
        }
        return out
      })
      expect(cut).toEqual([])
    }
    /** Every button's words against what is behind them. */
    const contrasts: Record<string, number> = {}
    const readable = async (theme: string): Promise<void> => {
      const found = await panel().evaluate((el) => {
        const rgba = (c: string): number[] => {
          const n = (c.match(/[\d.]+/g) ?? []).map(Number)
          return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? (n.length ? 1 : 0)]
        }
        const over = (a: number[], b: number[]): number[] => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1)
        const light = (c: number[]): number => {
          const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const probe = document.createElement('i')
        probe.style.color = 'var(--bg-content)'
        el.append(probe)
        const base = rgba(getComputedStyle(probe).color)
        probe.remove()
        return [...el.querySelectorAll('button:not(:disabled)')].map((b) => {
          const behind: number[][] = []
          for (let e: Element | null = b; e; e = e.parentElement) behind.push(rgba(getComputedStyle(e).backgroundColor))
          const bg = behind.reduceRight((under, c) => over(c, under), base)
          const [x, y] = [light(over(rgba(getComputedStyle(b).color), bg)), light(bg)]
          return { words: b.textContent!, go: b.classList.contains('go'), ratio: (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
        })
      })
      for (const f of found) {
        contrasts[`${theme}: ${f.words}`] = Math.round(f.ratio * 100) / 100
        expect(f.ratio, `${f.words} (${theme})`).toBeGreaterThan(f.go ? 4.5 : 3)
      }
    }
    const widths: Record<string, number> = {}
    const shots = async (name: string, show?: string): Promise<void> => {
      for (const [w, h, wide] of [[1440, 900, 'wide'], [860, 700, 'narrow']] as const) {
        await size(w, h)
        await page.waitForTimeout(400)
        widths[wide] = await panel().evaluate((el) => el.clientWidth)
        await whole()
        if (show) await panel().getByTestId(show).evaluate((el) => el.scrollIntoView({ block: 'end' }))
        for (const t of ['light', 'dark']) {
          await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
          await page.waitForTimeout(250)
          await readable(t)
          await page.screenshot({ path: join(OUT!, `${name}-${wide}-${t}.png`) })
        }
      }
      await size(1440, 900)
    }

    // Without a key: what GitHub says, and one quiet line.
    console.log(await call('app_builds', { project: 'Draft app' }))
    console.log(await call('app_open_view', { view: 'builds', project: 'Draft app' }))
    await expect(panel().getByTestId('apple-offer')).toBeVisible({ timeout: 30_000 })
    await panel().getByRole('button', { name: 'Earlier builds' }).click()
    await expect(panel().getByTestId('build-status')).toHaveText(BUILDS.map(() => 'Built'))
    await shots('1-no-key')
    expect(await app.evaluate(() => (globalThis as unknown as { apple: { calls: number } }).apple.calls)).toBe(0)

    // Connecting, in place. First Apple says no.
    await panel().getByRole('button', { name: 'Show the status at Apple' }).click()
    await panel().getByTestId('apple-choose').click()
    await expect(panel().getByTestId('apple-file')).toHaveText('AuthKey_MADEUP1234.p8')
    await expect(panel().getByLabel('Key ID')).toHaveValue('MADEUP1234')
    await panel().getByLabel('Issuer ID').fill('00000000-1111-2222-3333-444444444444')
    await shots('2-connect', 'apple-connect')
    await apple('refused')
    await panel().getByTestId('apple-connect').click()
    await expect(panel().getByTestId('apple-error')).toContainText('didn’t accept this key')
    await shots('3-connect-refused', 'apple-connect')
    // Apple takes the key and then hangs: connected all the same, and the page is there.
    await apple('slow')
    await panel().getByTestId('apple-connect').click()
    await expect(panel().getByTestId('apple-foot')).toContainText('Asking Apple…', { timeout: 5_000 })
    await expect(panel().getByTestId('apple-form')).toHaveCount(0)
    await expect(panel().getByTestId('build-status')).toHaveText(BUILDS.map(() => 'Built'))
    await shots('10-asking')
    await apple('ok')

    const WORDS = [
      'Processing at Apple', 'Ready for internal testers', 'Waiting for Apple’s review', 'Refused for external testers',
      'With external testers', 'Built, not found at Apple', 'Waiting for App Store review', 'Live on the App Store', 'Expired'
    ]
    await expect(panel().getByTestId('build-status')).toHaveText(WORDS, { timeout: 20_000 })
    await expect(panel().getByTestId('apple-form')).toHaveCount(0)
    await expect(panel().locator('.bx-row').first()).toContainText('1.0.7 (231)')
    await shots('4-statuses')
    const text = await call('app_builds', { project: 'Draft app' })
    console.log(text)
    expect(text).toContain('at Apple: Processing at Apple')
    expect(text).toContain('Refused for external testers')

    // Apple silent: the last statuses, and from when.
    await apple('silent')
    await later(20)
    await call('app_builds', { project: 'Draft app' })
    await expect(panel().getByTestId('apple-problem')).toContainText('Statuses are from today', { timeout: 40_000 })
    await expect(panel().getByTestId('build-status')).toHaveText(WORDS)
    await shots('5-apple-silent')

    // The key was taken back at Apple.
    await apple('refused')
    await later(20)
    await call('app_builds', { project: 'Draft app' })
    await expect(panel().getByTestId('apple-problem')).toContainText('doesn’t accept', { timeout: 40_000 })
    await shots('6-key-refused')
    await apple('ok')
    // Another key: what happens to the old one is said first, and that the file stayed afterwards.
    await panel().getByRole('button', { name: 'Use another key' }).click()
    await app.evaluate((_e, p) => void ((globalThis as unknown as { apple: { p8: string } }).apple.p8 = p), link)
    await panel().getByTestId('apple-choose').click()
    await expect(panel().getByLabel('Key ID')).toHaveValue('MADEUP5678')
    await panel().getByRole('checkbox').check()
    await expect(panel().getByTestId('apple-replaces')).toHaveText('This replaces the key MADEUP1234 and deletes it from this Mac.')
    await shots('11-another-key', 'apple-connect')
    await panel().getByTestId('apple-connect').click()
    await expect(panel().getByTestId('apple-note')).toContainText('only a link', { timeout: 10_000 })
    await expect(panel().getByTestId('build-status')).toHaveText(WORDS, { timeout: 20_000 })
    await shots('12-file-not-moved', 'apple-note')
    await panel().getByRole('button', { name: 'OK', exact: true }).click()
    await expect(panel().getByTestId('apple-note')).toHaveCount(0)

    // Another project offers the key that is there; then this one lets go of it.
    await call('app_open_view', { view: 'builds', project: 'Second app' })
    await panel().getByRole('button', { name: 'Show the status at Apple' }).click()
    await expect(panel().getByRole('button', { name: 'Use the key of Draft app' })).toBeVisible()
    await shots('7-use-another-projects-key')
    await panel().getByRole('button', { name: 'Use the key of Draft app' }).click()
    await expect(panel().getByTestId('build-status').first()).toHaveText('Processing at Apple', { timeout: 20_000 })
    await panel().getByTestId('apple-disconnect').click()
    await panel().getByTestId('apple-disconnect-yes').click()
    await expect(panel().getByTestId('apple-offer')).toBeVisible({ timeout: 20_000 })
    await expect(panel().getByTestId('build-status').first()).toHaveText('Built')

    await call('app_builds', { project: 'Desk app' })
    await call('app_open_view', { view: 'builds', project: 'Desk app' })
    await expect(panel().getByTestId('builds-running')).toBeVisible({ timeout: 20_000 })
    for (const b of await panel().getByRole('button', { name: 'Earlier builds' }).all()) await b.click()
    await shots('9-released-failed-building')

    // Settings names it, says no agent can use it, and shows nothing of it.
    await page.click('.sidebar-settings[title="Settings"]')
    await page.locator('.settings-nav-item', { hasText: 'Logins' }).first().click()
    const kept = page.getByTestId('keys-settings')
    await expect(kept).toContainText('App Store Connect MADEUP5678')
    await expect(kept).toContainText('Agents can’t use it')
    await kept.scrollIntoViewIfNeeded()
    for (const t of ['light', 'dark']) {
      await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
      await page.waitForTimeout(250)
      await page.screenshot({ path: join(OUT!, `8-settings-${t}.png`) })
    }

    // The key: not in the window, not in what an agent read, not in the data folder, not in the output.
    const secret = pem.split('\n')[1]
    expect(await page.content()).not.toContain(secret)
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain(secret)
    expect(text + output.join('')).not.toContain(secret)
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = join(d, n)
        const s = statSync(p, { throwIfNoEntry: false })
        return !s ? [] : s.isDirectory() ? walk(p) : s.isFile() ? [p] : []
      })
    for (const f of walk(data)) if (readFileSync(f).includes(secret)) throw new Error(`the key is in ${f}`)
    expect(await app.evaluate(() => (globalThis as unknown as { apple: { bad: string[] } }).apple.bad)).toEqual([])
    console.log('panel widths', widths, 'contrast', contrasts)
  } finally {
    await app.close()
  }
})
