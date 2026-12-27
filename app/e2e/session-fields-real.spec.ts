import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The Conductor corrects the datapoints of an agent's card (2026-12-27, "conductor should be able to change any
 * datapoint in the agent session"): supercut's real agents on a clone of the real stores (COVE_PERF_DATA), through
 * the app's own tool server, as its Conductor calls it. Every agent CLI is a stand-in and the project a made-up
 * repository. Pictures before, changed and undone, light and dark, in FIELDS_SHOTS.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FIELDS_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and FIELDS_SHOTS')

const git = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim()

/**
 * The Conductor's stand-in: it asks for one change through the app's own tool server, with the person's message as
 * their words, and streams the call and its answer as the real CLI does.
 */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.357 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 's-' + process.pid, ...o }) + '\\n')
const said = (content) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content } })
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let buf = ''
process.stdin.on('data', async (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1)
    if (m.type === 'control_request') out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    // The last one: the app quotes earlier messages before this one.
    const quote = (text.match(/275 is slow|rename #275 to Playhead in the cut|send the old order now|rename #275 to Sums|take #275 out of Favorites|undo change \\d+/g) || []).pop()
    if (quote) {
      // Delayed: the order of before, only now carried out.
      const order = quote === 'send the old order now' ? 'rename #275 to Playhead in the cut' : quote
      const id = 'tu' + Math.random()
      const input = { ticket: 275, reason: 'the person asked', person_quote: order, changes: [{ field: 'title', value: quote === 'rename #275 to Sums' ? 'Sums' : 'Playhead in the cut' }] }
      if (quote.startsWith('take')) input.changes = [{ field: 'favorite', value: false, expect: true }]
      if (quote.startsWith('undo')) { delete input.ticket; delete input.changes; input.undo = Number(quote.slice(12)) }
      said([{ type: 'tool_use', id, name: 'mcp__cove-browser__conductor_update_session', input }])
      const raw = args[args.indexOf('--mcp-config') + 1]
      const server = Object.values(JSON.parse(raw.trim().startsWith('{') ? raw : fs.readFileSync(raw, 'utf8')).mcpServers).find((x) => x.url)
      const r = await fetch(server.url, { method: 'POST', headers: { ...server.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'conductor_update_session', arguments: input } }) })
      const t = await r.text()
      const a = JSON.parse(t.startsWith('{') ? t : t.split('\\n').find((l) => l.startsWith('data: ')).slice(6)).result
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: a.content[0].text, is_error: !!a.isError }] } })
      said([{ type: 'text', text: input.undo || input.changes[0].field === 'favorite' ? a.content[0].text : a.isError ? 'You gave #275 its title, so I left it.' : 'Renamed as you asked.' }])
    } else said([{ type: 'text', text: 'Nothing to do.' }])
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done', duration_api_ms: 900 })
  }
})
`

test('the Conductor corrects a card, is refused on facts, and undoes it', async () => {
  test.setTimeout(240_000)
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cove-fields-')))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude'), join(home, '.local', 'bin')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['claude', 'codex', 'agy']) {
    const p = join(home, '.local', 'bin', f)
    writeFileSync(p, f === 'claude' ? FAKE : '#!/bin/sh\nexit 0\n')
    chmodSync(p, 0o755)
  }
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  git(proj, 'init', '-q', '-b', 'main')
  writeFileSync(join(proj, '.gitignore'), '.worktrees/\n.superagent/\n')
  git(proj, 'add', '-A')
  git(proj, 'commit', '-q', '-m', 'init')
  const ws = sql("select id from workspaces where name = 'supercut'")
  const idOf = (n: number): string => sql(`select id from chats where workspaceId = '${ws}' and ticketNumber = ${n}`)
  const [AUTHOR, REVIEW] = [275, 281]
  sql(
    `update chats set provider='claude', claudeSessionId=null, cwd=case when cwd is null then null else '${proj}' end;
     update workspaces set path='${proj}';
     delete from conductor_watches; delete from routines; delete from queued_sends;
     update chats set conductorClosedAt=1 where conductorParentId is not null and workspaceId='${ws}' and ticketNumber not in (${AUTHOR}, ${REVIEW});
     update chats set conductorClosedAt=null, conductorState='idle', conductorStateWhy='', conductorStateBy='agent', keepUntilDone=0 where id='${idOf(AUTHOR)}';
     update chats set conductorClosedAt=null, conductorState='done', conductorStateWhy='verdict: fail', conductorStateBy='agent' where id='${idOf(REVIEW)}';`
  )
  const entry = join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(tmp, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(home, '.local', 'bin', 'claude'),
      COVE_E2E_AGY_BIN: join(home, '.local', 'bin', 'agy'),
      HOME: home,
      PATH: `${join(home, '.local', 'bin')}:/usr/bin:/bin`,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    await page.evaluate(async (id) => {
      const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      const here = async (): Promise<boolean> => (await window.cove.storeTree()).flatMap((g) => g.workspaces).some((x) => x.id === id)
      for (const sp of st.spaces) {
        if (await here()) return
        await window.cove.spacesSwitch(sp.id)
      }
    }, ws)
    const state = (): Promise<{ chatId: string; sessions: Record<string, unknown>[] }> =>
      page.evaluate(async (w) => (await window.cove.conductorGet(w)) as never, ws)
    const card = async (n: number): Promise<Record<string, unknown>> => (await state()).sessions.find((s) => s.ticket === n)!
    const mainChat = (await state()).chatId
    const call = async (name: string, args: object): Promise<{ text: string; refused: boolean }> => {
      const res = await fetch(`${readFileSync(join(tmp, 'mcp-url.txt'), 'utf8').trim()}?ws=${ws}&chat=${mainChat}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
      })
      const t = await res.text()
      const r = JSON.parse(t.startsWith('{') ? t : t.split('\n').find((l) => l.startsWith('data: '))!.slice(6)).result
      console.log('TOOL', name, JSON.stringify(args), '=>\n' + r.content[0].text)
      return { text: r.content[0].text, refused: !!r.isError }
    }
    const shots = async (name: string): Promise<void> => {
      await page.waitForTimeout(2_500)
      for (const t of ['light', 'dark']) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(250)
        await page.screenshot({ path: join(OUT!, `desktop-${name}-${t}.png`) })
      }
    }
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: 'supercut' }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    const slim = page.locator('[data-testid=conductor-compact]:visible').first()
    if (await slim.isVisible()) await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await shots('before')

    const was = await card(AUTHOR)
    const seen = await call('conductor_session_fields', { ticket: AUTHOR })
    expect(seen.text).toContain(`- title: "${was.title}"`)
    expect(seen.text).toMatch(/Cannot be changed, and why:[\s\S]*- unmerged: /)
    // Facts and the verdict are refused, and nothing beside them is changed.
    const no = await call('conductor_update_session', {
      ticket: REVIEW, reason: 'try', changes: [{ field: 'title', value: 'All fine' }, { field: 'verdict', value: 'pass' }, { field: 'unmerged', value: 0 }]
    })
    expect(no.refused).toBe(true)
    expect((await call('conductor_update_session', { ticket: REVIEW, reason: 'try', changes: [{ field: 'state', value: 'later' }] })).refused).toBe(true)
    expect(await card(REVIEW)).toMatchObject({ stateWhy: 'review found problems' })

    const done = await call('conductor_update_session', {
      ticket: AUTHOR,
      reason: 'the card named an old step',
      changes: [
        { field: 'title', value: 'Playhead after an edit', expect: was.title },
        { field: 'summary', value: 'Both playhead fixes are in; the iPad check is left.' },
        { field: 'state', value: 'waiting', why: 'waits for the iPad check', note: 'iPad check on Monday' },
        { field: 'icon', value: 'bug' },
        { field: 'group', value: 'Playback' }
      ]
    })
    expect(done.refused).toBe(false)
    expect(await card(AUTHOR)).toMatchObject({ title: 'Playhead after an edit', state: 'waiting', icon: 'bug', hand: { by: 'conductor', note: 'iPad check on Monday' } })
    await expect(page.getByText('Playhead after an edit').first()).toBeVisible({ timeout: 15_000 })
    await shots('changed')
    expect((await call('conductor_update_session', { ticket: AUTHOR, reason: 'late', changes: [{ field: 'title', value: 'Other', expect: was.title }] })).refused).toBe(true)

    for (const m of [...done.text.matchAll(/\(change (\d+)\)/g)].reverse())
      expect((await call('conductor_update_session', { undo: Number(m[1]), reason: 'back as it was' })).refused).toBe(false)
    const back = await card(AUTHOR)
    for (const k of ['title', 'summary', 'state', 'stateWhy', 'icon', 'group', 'hand']) expect([k, back[k]]).toEqual([k, was[k]])
    expect((await call('conductor_session_fields', { ticket: AUTHOR, fields: ['title'], history: true })).text).toMatch(/undone by/)
    await shots('undone')

    // The person gave the title. Speaking of the agent changes nothing; their order for exactly this does.
    const byHand = (title: string): Promise<unknown> =>
      page.evaluate(([id, t]) => window.cove.chatUpdate(id!, { title: t! }), [idOf(AUTHOR), title])
    await byHand(String(was.title))
    const box = page.locator('textarea.easy-input:visible').first()
    const tell = async (text: string): Promise<void> => {
      await box.fill(text)
      await box.press('Enter')
    }
    await tell('275 is slow')
    await expect(page.getByText('You gave #275 its title, so I left it.').last()).toBeVisible({ timeout: 40_000 })
    expect((await card(AUTHOR)).title).toBe(was.title)
    await expect(page.locator('.easy-receipt.failed:visible').last()).toContainText('Not changed')
    await shots('mention')
    await tell('rename #275 to Playhead in the cut')
    await expect(page.getByText('Renamed as you asked.').last()).toBeVisible({ timeout: 40_000 })
    expect((await card(AUTHOR)).title).toBe('Playhead in the cut')
    await expect(page.locator('.easy-receipt.updated:visible').last()).toContainText('Updated')
    await expect(page.locator('.easy-receipt.failed:visible').last()).toContainText('the person gave this title')
    await shots('ordered')

    // Their order, then their own rename by hand, then the order again from a Conductor that is late: theirs stays.
    const redo = (await call('conductor_session_fields', { ticket: AUTHOR, fields: ['title'], history: true })).text
    await byHand('Timeline, named by hand')
    await tell('send the old order now')
    await expect(page.getByText('You gave #275 its title, so I left it.')).toHaveCount(2, { timeout: 40_000 })
    expect((await card(AUTHOR)).title).toBe('Timeline, named by hand')
    await expect(page.getByText('Timeline, named by hand').first()).toBeVisible({ timeout: 15_000 })
    await shots('late')
    // Away and back by hand to what the order had made of it: its undo is off.
    await byHand('Playhead in the cut')
    const last = Number(/^(\d+)\. /m.exec(redo)![1])
    const undo = await call('conductor_update_session', { undo: last, reason: 'late undo' })
    expect(undo.refused).toBe(true)
    expect(undo.text).toContain('not undone')
    await expect.poll(async () => (await card(AUTHOR)).title, { timeout: 15_000 }).toBe('Playhead in the cut')

    // An order and its taking back in one message, of which the Conductor quotes only the order.
    await tell('rename #275 to Sums. Actually leave it as it is.')
    await expect(page.getByText('You gave #275 its title, so I left it.')).toHaveCount(3, { timeout: 40_000 })
    expect((await card(AUTHOR)).title).toBe('Playhead in the cut')
    await shots('taken-back')

    // A favorite the daily sweep had added: undo makes it that again, not one starred by hand today.
    const fav = (): string => sql(`select favorite, favoriteAt, favoriteOff from chats where id='${idOf(AUTHOR)}'`)
    const at = Date.now() - 2 * 86_400_000
    execFileSync('/usr/bin/sqlite3', ['-cmd', '.timeout 5000', join(data, 'cove.db'), `update chats set favorite=2, favoriteAt=${at}, favoriteOff=0 where id='${idOf(AUTHOR)}'`])
    // An agent is listed under Favorites nowhere, so what the person sees of it is the Conductor's answer.
    const answered = (t: string): Promise<void> => expect(page.getByText(t).last()).toBeVisible({ timeout: 40_000 })
    const unstar = async (): Promise<number> => {
      const before = Number(sql('select max(id) from session_edits'))
      await tell('take #275 out of Favorites')
      await expect.poll(() => Number(sql('select max(id) from session_edits')), { timeout: 40_000 }).toBeGreaterThan(before)
      return Number(sql('select max(id) from session_edits'))
    }
    const first = await unstar()
    expect(fav()).toBe('0||1')
    await answered(`change ${first}`)
    await shots('favorite-changed')
    await tell(`undo change ${first}`)
    await expect.poll(fav, { timeout: 40_000 }).toBe(`2|${at}|0`)
    await shots('favorite-undone')
    // Starred and taken out again by hand after the change: that is the person's, and undo leaves it.
    const second = await unstar()
    for (const on of [true, false]) await page.evaluate(([id, v]) => window.cove.chatSetFavorite(id as string, v as boolean), [idOf(AUTHOR), on] as const)
    await tell(`undo change ${second}`)
    await expect(page.getByText(`Change ${second} (favorite) not undone: it was changed`).last()).toBeVisible({ timeout: 40_000 })
    await shots('favorite-left')
    expect(fav()).toBe('0||1')
  } finally {
    await app.close().catch(() => undefined)
    execFileSync('rm', ['-rf', tmp])
  }
})
