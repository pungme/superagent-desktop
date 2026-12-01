import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync, readFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * agent_status and the protocol kept out of sight (2026-12-01), on a COPY of the real stores
 * (COVE_PERF_DATA, cloned here again). STATUS_SHOTS=<folder> saves light and dark pictures;
 * STATUS_LABEL names them. Launched through quiet.cjs (e2e/quiet-launch.cjs beside main/index.js).
 *
 * 1. Follow-ups that carried "As in your brief: end with one status line…" (wepush #139, the
 *    screenshot's view; superagent #233) draw only their own words.
 * 2. #253 (finished release whose notes say "until you pick an answer") is Done, not
 *    "Waiting · your decision".
 * 3. #233 ("WAITING ON beta.89 … to reach your Mac", this Mac runs a newer build): its card says the
 *    wait already happened; with keep-going on again it is told so, and the stand-in agent answers
 *    with agent_status done → Done.
 * 4. A stand-in agent that asks only through agent_status: its card and its chat show the question.
 * One more agent keeps running (stand-in) through it all.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.STATUS_SHOTS
const LABEL = process.env.STATUS_LABEL ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const sid = 's-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: [] })
let n = 0
const say = (text) => out({ type: 'assistant', message: { id: 'm' + (++n), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } })
const status = (input) => {
  const id = 'tu-' + (++n)
  out({ type: 'assistant', message: { id: 'm' + n, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name: 'mcp__cove-browser__agent_status', input }] } })
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Recorded.' }] } })
}
const done = () => out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sid, usage: { input_tokens: 10, output_tokens: 10 } })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(text.slice(0, 400)) + '\\n')
    if (/What you waited for happened/.test(text)) {
      setTimeout(() => {
        say('Checked on this Mac: it runs the newer build, and agents.log shows one Xcode build at a time for the last hour, none ran "anyway" after 2 minutes. The cap holds live.')
        status({ state: 'done', summary: 'Xcode cap confirmed live on the installed build' })
        done()
      }, 1500)
    } else if (/STATUS-ASK/.test(text)) {
      setTimeout(() => {
        say('Two ways to lay out the agents header. **A** keeps the strip on one line and scrolls it; **B** wraps it to two lines when the window is narrow.\\n\\n![A](/tmp/none-a.png)')
        status({ state: 'needs_you', summary: 'pick the header layout', ask: { question: 'Which header layout should ship?', options: [{ label: 'A: one line, scrolls', hint: 'never moves the chat' }, { label: 'B: wraps to two lines', hint: 'everything visible' }], next: 'I build the one you pick and send screenshots' } })
        done()
      }, 1500)
    }
    // Anything else: keeps running (the "running agent" of the check).
  }
})
setInterval(() => {}, 1000)
`

const ids = (db: string, project: string, tickets: number[]): Record<number, string> => {
  const q = `select c.ticketNumber, c.id from chats c join workspaces w on w.id = c.workspaceId where w.name = '${project}' and c.conductorParentId is not null and c.ticketNumber in (${tickets.join(',')})`
  const out: Record<number, string> = {}
  for (const l of execFileSync('sqlite3', [db, q], { encoding: 'utf8' }).trim().split('\n')) {
    const [t, id] = l.split('|')
    if (t) out[Number(t)] = id
  }
  return out
}

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and STATUS_SHOTS')

test('real data: protocol out of sight, states from agent_status, waits that already happened', async () => {
  test.setTimeout(900_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-status-data-'))
  for (const f of [
    'cove.db',
    'cove.db-wal',
    'cove.db-shm',
    'transcripts.sqlite',
    'transcripts.sqlite-wal',
    'transcripts.sqlite-shm'
  ])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  const sa = ids(db, 'superagent', [233, 253, 239])
  const wp = ids(db, 'wepush', [139])
  // #233 starts with keep-going off: Superagent may not send it anything, so its card shows the
  // wait that already happened; turning it back on lets the note go.
  execFileSync('sqlite3', [db, `update chats set conductorKeepOff = 1 where id = '${sa[233]}'`])
  const fake = mkdtempSync(join(tmpdir(), 'cove-status-fake-'))
  const log = join(fake, 'messages.log')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'quiet.cjs')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_WAIT_MS: '4000',
      FAKE_LOG: log,
      NODE_ENV: 'production'
    }
  })
  const shot = async (page: Page, name: string, el?: Locator): Promise<void> => {
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(500)
      const path = join(OUT!, `${LABEL}-${name}-${dark ? 'dark' : 'light'}.png`)
      if (el) await el.screenshot({ path })
      else await page.screenshot({ path })
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    await page.addStyleTag({
      content: 'html, body { background: var(--bg-content, #fff) !important; }'
    })

    const state = async (
      project: string,
      chatId: string
    ): Promise<{ state?: string; why?: string; n: number }> =>
      page.evaluate(
        async ([want, id]) => {
          const tree = await window.cove.storeTree()
          const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === want)
          const st = ws ? await window.cove.conductorGet(ws.id) : null
          const s = st?.sessions.find((x) => x.chatId === id)
          return {
            state: s?.state,
            why: s?.stateWhy,
            n: st?.sessions.filter((x) => x.status !== 'closed').length ?? 0
          }
        },
        [project, chatId] as const
      )

    // A running agent through it all (stand-in, never answers).
    if (sa[239])
      await page.evaluate((id) => void window.cove.conductorSend(id, 'Carry on, please.'), sa[239])

    const openConductor = async (project: string): Promise<void> => {
      const rows = page.getByTestId('sidebar-conductor-row')
      await expect(rows.first()).toBeVisible({ timeout: 30_000 })
      await rows.filter({ hasText: project }).first().locator('.sidebar-conductor-name').click()
      await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
        timeout: 30_000
      })
      await page.waitForTimeout(1500)
    }
    const card = (id: string): Locator =>
      page.locator(`[data-testid=conductor-session][data-chat="${id}"]:visible`).last()
    const openAgent = async (id: string): Promise<void> => {
      const c = card(id)
      await c.scrollIntoViewIfNeeded()
      await c
        .locator('.cr-title, .cr-name')
        .first()
        .click()
        .catch(() => c.click({ position: { x: 120, y: 18 } }))
      await page.waitForTimeout(3000)
    }
    const back = async (): Promise<void> => {
      await page.keyboard.press('Meta+BracketLeft')
      await page.waitForTimeout(900)
    }
    /** Wheel the opened agent's chat up until `text` shows, like a person. */
    const scrollTo = async (text: string): Promise<Locator> => {
      const msg = page
        .locator('.oa-chat-slot:visible ~ * .easy-msg, .easy-msg:visible')
        .filter({ hasText: text })
        .last()
      const slot = await page.locator('.oa-chat-slot:visible').first().boundingBox()
      for (let i = 0; slot && i < 80 && !(await msg.count()); i++) {
        await page.mouse.move(slot.x + slot.width / 2, slot.y + slot.height / 2)
        await page.mouse.wheel(0, -900)
        await page.waitForTimeout(200)
      }
      if (await msg.count()) await msg.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(800)
      return msg
    }
    const reminderShown = async (): Promise<number> =>
      page
        .locator('.easy-msg:visible')
        .filter({
          hasText:
            /As in your brief: end with one status line|Done means nothing is left to do at all/
        })
        .count()

    // 1. wepush #139: the follow-up of 16:40 ("Check that the rc3 restore…") and its reminder.
    const facts: Record<string, unknown> = {}
    if (wp[139]) {
      await openConductor('wepush')
      facts.wepushAgents = (await state('wepush', wp[139])).n
      await openAgent(wp[139])
      const m = await scrollTo('Check that the rc3 restore')
      facts.wp139Bubble = await m.count()
      facts.wp139Reminder = await reminderShown()
      expect(await reminderShown()).toBe(0)
      if (await m.count()) await shot(page, 'wepush-139-followup')
      await back()
    }

    await openConductor('superagent')
    facts.superagentAgents = (await state('superagent', sa[233])).n
    // #233's three follow-ups that carried the rules: their own words only.
    await openAgent(sa[233])
    const urgent = await scrollTo('Urgent, from the person (a second time today)')
    facts.sa233Bubble = await urgent.count()
    expect(await reminderShown()).toBe(0)
    if (await urgent.count()) await shot(page, 'superagent-233-followup')
    await back()

    // 2. #253: Done.
    await expect
      .poll(async () => (await state('superagent', sa[253])).state, { timeout: 30_000 })
      .toBe('done')
    facts.s253 = await state('superagent', sa[253])
    await card(sa[253]).scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    await page.waitForTimeout(600)
    await shot(page, 'card-253', card(sa[253]))

    // 3. #233: the wait already happened.
    await expect
      .poll(async () => (await state('superagent', sa[233])).why ?? '', { timeout: 60_000 })
      .toMatch(/^already happened: /)
    facts.s233Flagged = await state('superagent', sa[233])
    await card(sa[233]).scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    await page.waitForTimeout(800)
    await shot(page, 'card-233-already-happened', card(sa[233]))
    // Its opened header carries the whole reason.
    await openAgent(sa[233])
    await page.mouse.move(5, 5)
    await shot(page, 'opened-233-already-happened')
    await back()
    // Keep-going on again: Superagent tells it, it checks and says done through agent_status.
    await page.evaluate(
      async ([id]) => {
        const tree = await window.cove.storeTree()
        const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'superagent')!
        await window.cove.conductorSetKeepGoing(ws.id, id, true)
      },
      [sa[233]] as const
    )
    await expect
      .poll(async () => (await state('superagent', sa[233])).state, { timeout: 60_000 })
      .toBe('done')
    facts.s233After = await state('superagent', sa[233])
    await card(sa[233]).scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    await page.waitForTimeout(600)
    await shot(page, 'card-233-done', card(sa[233]))
    await openAgent(sa[233])
    await page.waitForTimeout(1500)
    const down = page.locator('button[title^="Jump to the newest message"]:visible').last()
    if (await down.count()) await down.click().catch(() => undefined)
    await page.waitForTimeout(1200)
    // Its chat: the note as one quiet line, its report, no agent_status row.
    expect(
      await page
        .locator('.easy-msg:visible, .easy-tool:visible')
        .filter({ hasText: 'agent_status' })
        .count()
    ).toBe(0)
    await shot(page, 'superagent-233-woken')
    await back()

    // 4. An agent that asks only through agent_status (#253's chat used as the stand-in).
    await page.evaluate(
      (id) => void window.cove.conductorSend(id, 'STATUS-ASK: which header layout?'),
      sa[253]
    )
    await expect
      .poll(async () => (await state('superagent', sa[253])).state, { timeout: 60_000 })
      .toBe('needs-you')
    facts.s253Ask = await state('superagent', sa[253])
    await card(sa[253]).scrollIntoViewIfNeeded()
    await page.waitForTimeout(1200)
    await expect(card(sa[253]).getByTestId('conductor-card-ask')).toHaveCount(1)
    await shot(page, 'card-ask-from-tool', card(sa[253]))
    await openAgent(sa[253])
    const choices = page
      .locator('.easy-choices:visible')
      .filter({ hasText: 'Which header layout should ship?' })
    await expect(choices).toHaveCount(1, { timeout: 15_000 })
    await choices.last().scrollIntoViewIfNeeded()
    await shot(page, 'chat-ask-from-tool')
    // The running agent is still running.
    if (sa[239]) facts.s239 = await state('superagent', sa[239])
    facts.sent = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0
    console.log('STATUS facts', JSON.stringify(facts))
    writeFileSync(join(OUT!, `${LABEL}-facts.json`), JSON.stringify(facts, null, 1))
  } finally {
    await app.close()
  }
})
