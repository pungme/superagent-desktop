import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs'
import { homedir, tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Idle agents sleep, with the REAL claude CLI (opt-in, spends a few tokens):
 *
 *   npm run build && CLAUDE_LIVE=1 SLEEP_LIVE_OUT=<dir> npx playwright test e2e/agent-sleep-live.spec.ts
 *
 * A fresh test profile (never the person's stores) with the setting at 1 minute ('cove.agentSleepMin',
 * the real path, no test override of the idle time; only the sleeper's tick is shortened). Conductor
 * agents:
 *   A is told a code word, goes idle, its `claude` is stopped and its card says it sleeps; asked for
 *     the word it is started again with `--resume <its own session id>` and answers it.
 *   B runs a long foreground command (working), C holds the build slot and D waits for it, E waits
 *     on a permission prompt, F is open on screen: none of them sleeps, well past the idle time.
 * SLEEP_LIVE_CONFIG_DIR runs it on another Claude login (a CLAUDE_CONFIG_DIR whose projects/ links
 * to ~/.claude/projects). SLEEP_LIVE_OUT gets the process lists, the reply, report.json and pictures (light and dark).
 */
const LIVE = process.env.CLAUDE_LIVE === '1'
const OUT = process.env.SLEEP_LIVE_OUT
const WORD = 'PELICAN-42'

test.skip(!LIVE, 'set CLAUDE_LIVE=1 to run against the real claude CLI')

type Row = {
  chatId: string
  title: string
  ticket: number
  state?: string
  stateWhy?: string
  sleeping?: boolean
  latest?: string
  summary?: string
  approval?: unknown
  slot?: { state: string }
}
type Proc = { pid: number; ppid: number; args: string }

function procs(): Proc[] {
  const out = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,args='], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024
  })
  return out
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] }))
}
/** The `claude` processes under the app (its agents). */
function claudes(appPid: number): Proc[] {
  const all = procs()
  const kids = new Map<number, Proc[]>()
  for (const p of all) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p])
  const out: Proc[] = []
  const stack = [appPid]
  const seen = new Set<number>()
  while (stack.length) {
    for (const k of kids.get(stack.pop()!) ?? []) {
      if (seen.has(k.pid)) continue
      seen.add(k.pid)
      // An agent's process (not `claude --version`, `auth status` or other short helpers).
      if (/\/claude(\s|$)/.test(k.args) && / -p /.test(k.args) && k.args.includes('stream-json'))
        out.push(k)
      stack.push(k.pid)
    }
  }
  return out
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const short = (p: Proc): string => {
  const r = /--resume\s+(\S+)/.exec(p.args)
  return `${p.pid} claude ${r ? `--resume ${r[1]}` : '(new session)'}`
}

let mcpUrl = ''
let wsId = ''
let mainId = ''
async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(mainId)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    }
  )
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  const msg = JSON.parse(json) as {
    result?: { content: { text?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

test('real claude: an idle agent sleeps and wakes into the same conversation; busy ones stay awake', async () => {
  test.setTimeout(900_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-sleep-live-'))
  const data = join(tmp, 'data')
  const proj = realpathSync(mkdtempSync(join(tmpdir(), 'cove-sleep-live-proj-')))
  mkdirSync(data)
  // `npm test` is a heavy job for the gate (shared/heavy-jobs.ts) and takes a while.
  writeFileSync(
    join(proj, 'package.json'),
    JSON.stringify({ name: 'sleep-live', private: true, scripts: { test: 'sleep 200' } }, null, 2)
  )
  writeFileSync(join(proj, 'README.md'), '# sleep live e2e\n')
  // Busy Mac: the gate hands out one slot, so a second `npm test` waits for it.
  const loadFile = join(tmp, 'load')
  writeFileSync(loadFile, '89 18')
  const urlFile = join(data, 'mcp-url.txt')
  if (OUT) mkdirSync(OUT, { recursive: true })
  const report: Record<string, unknown> = {}
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_LOAD: loadFile,
      COVE_E2E_SLEEP_TICK_MS: '5000',
      PATH: `${join(homedir(), '.local', 'bin')}:${process.env.PATH}`,
      // Another of the person's Claude logins, when the default one is out of usage.
      ...(process.env.SLEEP_LIVE_CONFIG_DIR
        ? { CLAUDE_CONFIG_DIR: process.env.SLEEP_LIVE_CONFIG_DIR }
        : {}),
      NODE_ENV: 'production'
    }
  })
  const appPid = app.process().pid!
  const t0 = Date.now()
  const at = (): string => `${Math.round((Date.now() - t0) / 1000)}s`
  const timeline: string[] = []
  const note = (s: string): void => {
    const line = `[${at()}] ${s}`
    timeline.push(line)
    console.log(line)
  }
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.conductorIntroduced', '1')
      // The setting itself (Settings → Agents → Memory), at 1 minute: mirrored to main's kv.
      localStorage.setItem('cove.agentSleepMin', '1')
      localStorage.setItem('cove.permissionMode', 'bypassPermissions')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree
        .flatMap((g) => g.workspaces)
        .find((w) => w.name === 'e2e-project' || w.name.startsWith('cove-sleep-live-proj'))!
      return { wsId: ws.id, state: await window.cove.conductorEnable(ws.id, []) }
    })
    wsId = made.wsId
    mainId = made.state!.chatId
    const rows = async (): Promise<Row[]> =>
      page.evaluate(async (id) => (await window.cove.conductorGet(id))!.sessions as Row[], wsId)
    const row = async (title: string): Promise<Row | undefined> =>
      (await rows()).find((r) => r.title === title)
    // Which `claude` is whose: a spawn's new process (Main may start one of its own too).
    const pidOf: Record<string, number> = {}
    const spawn = async (title: string, task: string): Promise<void> => {
      await tool('conductor_spawn_session', { task, title, now: true })
      await expect.poll(async () => (await row(title))?.chatId, { timeout: 30_000 }).toBeTruthy()
      const chat = (await row(title))!.chatId
      // Its process carries the chat's id (its MCP config file is mcp-<ws>-<chat>.json).
      await expect
        .poll(() => claudes(appPid).some((p) => p.args.includes(chat)), { timeout: 90_000 })
        .toBe(true)
      pidOf[title] = claudes(appPid).find((p) => p.args.includes(chat))!.pid
      const mine = { pid: pidOf[title] }
      note(`spawned ${title}: pid ${mine.pid}`)
    }

    // 1. A: told the code word.
    await spawn(
      'Code word',
      `Remember this made-up code word: ${WORD}. Nothing else to do: reply in one short line that you have it, and end with DONE.`
    )
    // B: works (a long foreground command).
    await spawn(
      'Long command',
      // Not a bare `sleep N`: Claude Code refuses a long foreground sleep and tells it to background it.
      "Run exactly this Bash command in the FOREGROUND (not run_in_background), with timeout 600000: `python3 -c 'import time; time.sleep(240)'`. Then say it finished and end with DONE."
    )
    // C: holds the one build slot.
    await spawn(
      'Slot holder',
      'Run `npm test` in this folder with the Bash tool in the FOREGROUND (not run_in_background), timeout 600000, and report its exit code. End with DONE.'
    )
    await expect
      .poll(async () => (await row('Slot holder'))?.slot?.state, { timeout: 120_000 })
      .toBe('running')
    note('Slot holder holds the build slot')
    // D: waits for it.
    await spawn(
      'Slot waiter',
      'Run `npm test` in this folder with the Bash tool in the FOREGROUND (not run_in_background), timeout 600000, and report its exit code. End with DONE.'
    )
    // E: a permission prompt the person has not answered (this agent alone starts in Ask mode).
    await page.evaluate(() => localStorage.setItem('cove.permissionMode', 'ask'))
    await spawn(
      'Needs approval',
      'Run this Bash command: `touch e-approved.txt` (it needs my permission; ask for it). Then end with DONE.'
    )
    await page.evaluate(() => localStorage.setItem('cove.permissionMode', 'bypassPermissions'))
    // F: open on screen.
    await spawn('On screen', 'Say hello in one line and end with DONE.')

    await expect
      .poll(async () => (await row('Slot waiter'))?.slot?.state, { timeout: 120_000 })
      .toBe('waiting')
    note('Slot waiter waits for the build slot')
    await expect
      .poll(async () => !!(await row('Needs approval'))?.approval, { timeout: 120_000 })
      .toBe(true)
    note('Needs approval has an open permission prompt')
    await expect
      .poll(async () => (await row('Code word'))?.state, { timeout: 120_000 })
      .toBe('done')
    await expect
      .poll(async () => (await row('On screen'))?.state, { timeout: 120_000 })
      .toBe('done')
    note('Code word and On screen finished their turns')

    // Open the Conductor and F's chat beside it.
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const fChat = (await row('On screen'))!.chatId
    await page
      .locator(`[data-testid=conductor-session][data-chat="${fChat}"] .cr-open`)
      .first()
      .click()
    await expect(page.getByTestId('agent-docked-chat')).toBeVisible({ timeout: 20_000 })
    note('On screen opened in the window')

    const before = claudes(appPid)
    report.processesBefore = before.map(short)
    note(`processes before: ${before.map(short).join(' | ')}`)
    const aPid = pidOf['Code word']
    const aChat = (await row('Code word'))!.chatId
    const sid = sql(`select claudeSessionId from chats where id = '${aChat}'`)
    report.codeWordSession = sid
    expect(sid).toMatch(/^[0-9a-f-]{36}$/)
    expect(alive(aPid)).toBe(true)

    // 2. A sleeps after a minute idle: its process is gone, the card keeps Done and says asleep.
    await expect.poll(() => alive(aPid), { timeout: 150_000, intervals: [2000] }).toBe(false)
    note(`Code word's claude (pid ${aPid}) stopped`)
    await expect
      .poll(async () => (await row('Code word'))?.sleeping, { timeout: 20_000 })
      .toBe(true)
    expect((await row('Code word'))?.state).toBe('done')
    const log = readFileSync(join(data, 'agents.log'), 'utf8')
    const stopLine = log
      .split('\n')
      .find((l) => l.includes(`chat=${aChat}`) && l.includes('why=asleep'))
    report.stopLine = stopLine
    expect(stopLine).toMatch(/why=asleep: idle 1 min/)
    const after = claudes(appPid)
    report.processesAfterSleep = after.map(short)
    note(`processes after sleep: ${after.map(short).join(' | ')}`)

    // 4. The others stay awake well past the idle time (their last event was over a minute ago).
    await page.waitForTimeout(75_000)
    const awake: Record<string, unknown> = {}
    for (const t of ['Long command', 'Slot holder', 'Slot waiter', 'Needs approval', 'On screen']) {
      const r = await row(t)
      awake[t] = {
        pid: pidOf[t],
        alive: alive(pidOf[t]),
        state: r?.state,
        why: r?.stateWhy,
        slot: r?.slot?.state,
        approval: !!r?.approval,
        sleeping: !!r?.sleeping
      }
    }
    report.stayAwake = awake
    note(`stay-awake check: ${JSON.stringify(awake)}`)
    for (const t of Object.keys(awake)) {
      expect((awake[t] as { alive: boolean }).alive, `${t} awake`).toBe(true)
      expect((awake[t] as { sleeping: boolean }).sleeping, `${t} not marked asleep`).toBe(false)
    }
    expect((await row('Slot waiter'))?.slot?.state).toBe('waiting')
    expect(!!(await row('Needs approval'))?.approval).toBe(true)

    // Pictures: the list with A asleep (back to all agents), light and dark.
    await page.locator('.cd-view:not(.cd-out)').getByTestId('conductor-inspector-back').click()
    const aCard = page.locator(`[data-testid=conductor-session][data-chat="${aChat}"]`).first()
    await expect(aCard.getByTestId('conductor-sleeping')).toBeVisible({ timeout: 15_000 })
    if (OUT)
      for (const theme of ['light', 'dark'] as const) {
        await app.evaluate(({ nativeTheme }, t) => {
          nativeTheme.themeSource = t
        }, theme)
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(700)
        await page.screenshot({ path: join(OUT, `asleep-${theme}.png`) })
        await aCard.screenshot({ path: join(OUT, `asleep-card-${theme}.png`) })
      }

    // 3. Asked for the word: woken by resuming the same conversation, and it answers.
    await tool('conductor_send_to_session', {
      ticket: (await row('Code word'))!.ticket,
      text: 'What was the code word I gave you? Answer with the word, then end with DONE.',
      now: true
    })
    await expect
      .poll(() => claudes(appPid).find((p) => p.args.includes(`--resume ${sid}`)), {
        timeout: 60_000
      })
      .toBeTruthy()
    const woke = claudes(appPid).find((p) => p.args.includes(`--resume ${sid}`))!
    report.wokenProcess = short(woke)
    note(`woken: ${short(woke)}`)
    // The answer, read from the conversation's own file: the same session, so the same file,
    // with the question and the reply after it (the first turn already named the word, so a reply
    // is only counted after the question).
    const projDir = join(homedir(), '.claude', 'projects', proj.replace(/[^a-zA-Z0-9]/g, '-'))
    const jsonl = join(projDir, `${sid}.jsonl`)
    const answer = (): string => {
      if (!existsSync(jsonl)) return ''
      const lines = readFileSync(jsonl, 'utf8').split('\n').filter(Boolean)
      const asked = lines.findIndex((l) => l.includes('What was the code word I gave you'))
      if (asked < 0) return ''
      for (const l of lines.slice(asked + 1)) {
        const d = JSON.parse(l) as { type?: string; message?: { content?: unknown } }
        if (d.type !== 'assistant' || !Array.isArray(d.message?.content)) continue
        const text = (d.message!.content as { type: string; text?: string }[])
          .filter((c) => c.type === 'text')
          .map((c) => c.text ?? '')
          .join('')
        if (text.trim()) return text
      }
      return ''
    }
    await expect.poll(answer, { timeout: 180_000, intervals: [2000] }).toContain(WORD)
    report.reply = answer()
    report.sameTranscript = true
    note(`reply: ${answer()}`)
    await expect.poll(async () => (await row('Code word'))?.sleeping).toBeFalsy()
    report.replyState = (await row('Code word'))?.state
    report.processesAfterWake = claudes(appPid).map(short)
    report.timeline = timeline
    if (OUT) {
      writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2))
      await page.screenshot({ path: join(OUT, 'woken-dark.png') })
    }
    console.log('SLEEP LIVE REPORT', JSON.stringify(report, null, 2))
  } finally {
    await app.close().catch(() => undefined)
    // The test project's conversations in ~/.claude (only this run's folder).
    const projDir = join(homedir(), '.claude', 'projects', proj.replace(/[^a-zA-Z0-9]/g, '-'))
    if (OUT) {
      // What happened, for a failed run: the app's agent log and the conversations.
      const logs = join(OUT, 'logs')
      mkdirSync(logs, { recursive: true })
      for (const f of ['agents.log', 'hooks.log'])
        if (existsSync(join(data, f))) copyFileSync(join(data, f), join(logs, f))
      if (existsSync(projDir)) execFileSync('/bin/cp', ['-R', projDir, join(logs, 'transcripts')])
      writeFileSync(join(logs, 'timeline.txt'), timeline.join('\n'))
    }
    if (projDir.includes('cove-sleep-live-proj')) rmSync(projDir, { recursive: true, force: true })
    for (const d of [tmp, proj]) rmSync(d, { recursive: true, force: true })
  }
})
