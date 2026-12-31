import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A review that only lacks a run is "Not tested yet", never "problems found" (2026-12-31, "how do we fix this").
 * STATES_SHOTS=<dir>: a made-up project with a card in every state, light and dark.
 * COVE_PERF_DATA + REAL_SHOTS=<dir> + REVIEW_PROJECT: the open review cards of a clone of the real stores (private).
 * REVIEW_KV=<file with {key, value}>: put in the clone first (a check recorded since).
 * Every agent CLI is a stand-in; every folder a scratch one.
 */
const STATES = process.env.STATES_SHOTS
const DATA = process.env.COVE_PERF_DATA
const REAL = process.env.REAL_SHOTS
const PROJECT = process.env.REVIEW_PROJECT ?? ''

function folders(): { tmp: string; data: string; proj: string; home: string; sql: (q: string) => string } {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-untested-'))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude'), join(home, '.local', 'bin')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['claude', 'codex', 'agy']) {
    const p = join(home, '.local', 'bin', f)
    writeFileSync(p, '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.314 (Claude Code)"\nexit 0\n')
    chmodSync(p, 0o755)
  }
  const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db')], { input: q, encoding: 'utf8' }).trim()
  return { tmp, data, proj, home, sql }
}

async function launch(f: ReturnType<typeof folders>, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const entry = join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const bin = join(f.home, '.local', 'bin')
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: f.data,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_AGY_BIN: join(bin, 'agy'),
      HOME: f.home,
      PATH: `${bin}:/usr/bin:/bin`,
      NODE_ENV: 'production',
      ...env
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.sidebarCollapsed', '0')
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 1000))
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 60_000 })
  return { app, page }
}

/** The dots of the review cards as drawn, and their words. */
const cards = (page: Page): Promise<{ id: string; text: string; dot: string; red: boolean }[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid=conductor-session]')]
      .filter((c) => (c as HTMLElement).offsetParent)
      .map((c) => ({
        id: c.getAttribute('data-chat')!,
        text: (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
        dot: c.querySelector('.cr-dot')?.className ?? '',
        red: !!c.querySelector('.cr-dot.rv-problems')
      }))
  )

async function both(page: Page, dir: string, name: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  const panel = page.locator('[data-testid=conductor-panel]:visible')
  for (const t of ['light', 'dark']) {
    await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(dir, `${name}-${t}.png`) })
  }
  await expect(panel).toHaveCount(1)
}

const RUN = 'iPhone runs in German and English, because every simulator was in use'
const F = {
  a: '[major] src/Ticket.tsx:12 the total ignores the discount — order 3 shows 40 instead of 36 — subtract it first',
  b: '[major] src/Seat.tsx:40 a taken seat can be picked again — two orders for seat 7 — read the seat before saving',
  c: '[minor] src/Mail.tsx:8 the date is cut off at 390 px — picture — allow two lines'
}
const listed = (...f: string[]): string => `VERDICT: fail\nSUMMARY: It does not hold up yet.\nNOT VERIFIED: none\nFINDINGS:\n${f.join('\n')}`
const STATE_CARDS: { title: string; report: string; fixed?: number; label: RegExp }[] = [
  { title: 'Seat picker', report: `VERDICT: fail\nSUMMARY: The web side passed and I found no blocker or major problem. It fails only because the iPhone tests could not be done.\nNOT VERIFIED: ${RUN}\nFINDINGS: none`, label: /Not tested yet: iPhone run/ },
  { title: 'Ticket prices', report: listed(F.a, F.b, F.c), label: /problems found/i },
  { title: 'Door list', report: listed(F.a, F.b, F.c), fixed: 1, label: /1 of 3 still open/i },
  { title: 'Reminder mail', report: listed(F.a, F.b), fixed: 2, label: /resolved/i },
  { title: 'Coat check', report: `VERDICT: not tested\nSUMMARY: All else is fine.\nNOT VERIFIED: ${RUN}\nFINDINGS:\n${F.c}`, label: /Not tested yet: iPhone run.*1 minor point open/ },
  { title: 'Venue map', report: 'VERDICT: pass\nSUMMARY: All of it works.\nNOT VERIFIED: none\nFINDINGS: none', label: /passed/i }
]

test('every state of a review card, made up', async () => {
  test.skip(!STATES, 'set STATES_SHOTS')
  test.setTimeout(240_000)
  const f = folders()
  const g = (...a: string[]): string => execFileSync('git', ['-C', f.proj, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim()
  g('init', '-q', '-b', 'main')
  g('commit', '-q', '--allow-empty', '-m', 'init')
  const rev = g('rev-parse', 'HEAD')
  let { app, page } = await launch(f, { COVE_E2E_PROJECT: f.proj })
  try {
    const ws = await page.evaluate(async () => {
      const w = (await window.cove.storeTree()).flatMap((x) => x.workspaces).find((x) => x.name === 'e2e-project')!
      return { id: w.id, main: (await window.cove.conductorEnable(w.id, []))!.chatId }
    })
    await app.close()
    const q = (s: string): string => `'${s.replaceAll("'", "''")}'`
    const t0 = Date.now() - 600_000
    STATE_CARDS.forEach((c, i) => {
      const [author, review] = [`author-${i}`, `review-${i}`]
      const pass = /VERDICT: pass/.test(c.report)
      const at = t0 + i * 1000
      const info = { state: pass ? 'verified' : 'needs-fixes', verdict: pass ? 'pass' : 'fail', summary: c.report.split(/VERDICT: .*\n/)[1], rounds: 2, reviewerChatId: review, reviewerTicket: 202 + i * 2, target: 'branch', signature: '0|', at }
      const row = (id: string, title: string, n: number, rest: string): string =>
        `insert into chats (id, workspaceId, title, provider, position, updatedAt, data, cwd, conductorParentId, ticketNumber, conductorState, conductorStateBy, conductorStateVersion, conductorStateAt, conductorStateWhy, conductorReviewOf, conductorReview, conductorSummary)
         values (${q(id)}, ${q(ws.id)}, ${q(title)}, 'claude', ${n}, ${at}, '[]', ${q(f.proj)}, ${q(ws.main)}, ${n}, 'done', 'agent', 13, ${at}, ${rest}, ${q(id.startsWith('author') ? 'It is built and on main.' : pass ? 'All of it works.' : 'Read the code and ran the pages.')});`
      const event = (id: string, seq: number, kind: string, text: string): string =>
        `insert into chat_events (chatId, seq, ts, kind, data) values (${q(id)}, ${seq}, ${at}, '${kind}', ${q(JSON.stringify({ kind, text }))});`
      f.sql(
        row(author, c.title, 201 + i * 2, `null, null, ${q(JSON.stringify(info))}`) +
          row(review, `Review: ${c.title}`, 202 + i * 2, `'verdict: ${pass ? 'pass' : 'fail'}', '${author}', null`) +
          event(author, 1, 'user', `Build: ${c.title}`) + event(author, 2, 'assistant', 'It is built.') +
          event(review, 1, 'user', `Review: ${c.title}`) + event(review, 2, 'assistant', c.report)
      )
      if (!c.fixed) return
      const findings = c.report.split('\n').filter((l) => l.startsWith('[')).map((l, n) => ({ n: n + 1, level: /\[(\w+)/.exec(l)![1], text: l.replace(/^\[\w+\] /, '') }))
      const checks = findings.slice(0, c.fixed).map((x) => ({ n: x.n, result: 'fixed', evidence: 'Ran the order again: right now', revision: rev, by: 'the Conductor', at, fixedIn: rev, file: 'src/Ticket.tsx', quote: 'const total = sum - discount' }))
      f.sql(`insert into kv (key, value) values ('conductor.reviewChecks:${review}', ${q(JSON.stringify([{ verdictAt: at, reviewed: rev, findings, checks, onMain: true, workOnMain: true, authorHas: true, authorLanded: rev }]))});`)
    })
    f.sql(`update workspaces set name = 'Box Office' where id = ${q(ws.id)}`)
    ;({ app, page } = await launch(f))
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(2000)
    const seen = await cards(page)
    console.log(JSON.stringify(seen, null, 1))
    await both(page, STATES!, 'states')
    for (const [i, c] of STATE_CARDS.entries()) {
      const r = seen.find((x) => x.id === `review-${i}`)
      expect(r?.text, c.title).toMatch(c.label)
      expect(r!.red, c.title).toBe(i === 1 || i === 2)
      // The author's waiting card says it once, and its pill is whole.
      if (/^Not tested/.test(c.label.source)) {
        const card = page.locator(`[data-testid=conductor-session][data-chat="author-${i}"]:visible`)
        expect((await card.innerText()).match(/not tested yet/gi), c.title).toHaveLength(1)
        expect(await card.getByTestId('conductor-pill').evaluate((el) => el.scrollWidth - el.clientWidth), c.title).toBeLessThanOrEqual(0)
      }
    }
  } finally {
    await app.close().catch(() => undefined)
    execFileSync('rm', ['-rf', f.tmp])
  }
})

test('the open review cards of a real project', async () => {
  test.skip(!DATA || !REAL || !PROJECT, 'set COVE_PERF_DATA, REAL_SHOTS and REVIEW_PROJECT')
  test.setTimeout(240_000)
  const f = folders()
  for (const n of ['cove.db', 'transcripts.sqlite']) if (existsSync(join(DATA!, n))) execFileSync('cp', ['-c', join(DATA!, n), join(f.data, n)])
  f.sql(`update chats set provider='claude', cwd=case when cwd is null then null else '${f.proj}' end; update workspaces set path='${f.proj}';
    delete from conductor_watches; delete from routines; delete from queued_sends;`)
  if (process.env.REVIEW_KV) {
    const kv = JSON.parse(readFileSync(process.env.REVIEW_KV, 'utf8')) as { key: string; value: string }
    f.sql(`update kv set value='${kv.value.replaceAll("'", "''")}' where key='${kv.key}'`)
  }
  const { app, page } = await launch(f)
  try {
    const reviewers = await page.evaluate(async (name) => {
      const find = async (): Promise<string | undefined> => (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((x) => x.name === name)?.id
      let id = await find()
      for (const sp of ((await window.cove.spacesList()) as { spaces: { id: string }[] }).spaces) {
        if (id) break
        await window.cove.spacesSwitch(sp.id)
        id = await find()
      }
      return (await window.cove.conductorGet(id!))!.sessions.filter((s) => s.status !== 'closed' && /review|tested/.test(s.stateWhy ?? ''))
    }, PROJECT)
    for (const s of reviewers) console.log('REVIEWER', s.ticket, '|', s.stateWhy, '|', s.reviewCheck ?? '-')
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(2500)
    const seen = await cards(page)
    for (const c of seen) console.log('CARD', c.red ? 'RED' : '-', c.text.slice(0, 200))
    const first = reviewers.find((s) => /not tested/.test(s.stateWhy ?? '')) ?? reviewers[0]
    await page.locator(`[data-testid=conductor-session][data-chat="${first.chatId}"]:visible`).first().scrollIntoViewIfNeeded()
    await both(page, REAL!, process.env.REVIEW_KV ? 'real-note-taken' : 'real')
    for (const s of reviewers.filter((x) => /not tested/.test(x.stateWhy ?? ''))) expect(seen.find((c) => c.id === s.chatId)?.red).toBe(false)
  } finally {
    await app.close().catch(() => undefined)
    execFileSync('rm', ['-rf', f.tmp])
  }
})
