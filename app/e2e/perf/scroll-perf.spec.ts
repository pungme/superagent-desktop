import { test, expect, _electron as electron, type Page, type CDPSession } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'
import { ev } from './_replay'
import { FAKE_STREAM, startScrollSampling, stopScrollSampling, judgeScroll, wheelScroll } from '../_scroll'

/**
 * Scrolling a real chat while agents stream (2026-12-30, "why does the scrolling so bad"): an agent
 * opened from the Conductor's list, the Main chat and a normal chat, on a COPY of the real stores.
 *
 *   PERF=1 COVE_PERF_DATA=<copies of cove.db + transcripts.sqlite> npx playwright test e2e/perf/scroll-perf.spec.ts
 *
 * SCROLL_PROJECT / SCROLL_AGENT (a part of its title) pick the agent; SCROLL_VIEWS=agent,main,chat;
 * SCROLL_STREAM=<n> agents write made-up replies meanwhile; SCROLL_OUT=<dir> keeps frames, traces and
 * stills; PERF_APP_MAIN measures another build. The window is fully transparent and click-through
 * (quiet.ts), so it paints and nobody sees it. It reports; e2e/chat-scroll-steady.spec.ts asserts.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SCROLL_OUT
const PROJECT = process.env.SCROLL_PROJECT ?? 'superagent'
const AGENT = process.env.SCROLL_AGENT ?? ''
const STREAM = Number(process.env.SCROLL_STREAM ?? 5)
const VIEWS = (process.env.SCROLL_VIEWS ?? 'agent,main,chat').split(',')
const PROFILE = process.env.SCROLL_PROFILE === '1'
const DISTANCE = Number(process.env.SCROLL_DISTANCE ?? 10800)

type Ev = { name: string; ph: string; ts: number; dur?: number; tid: number; pid: number; args?: { name?: string } }

type Profile = {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[]
  samples: number[]
  timeDeltas: number[]
}

/** What ran in the stretches a thread was busy for more than `ms` without a rest: their length and the heaviest functions. */
function longStretches(p: Profile, ms: number): string[] {
  const byId = new Map(p.nodes.map((n) => [n.id, n]))
  const parent = new Map<number, number>()
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const label = (id: number): string => {
    const f = byId.get(id)!.callFrame
    return `${f.functionName || '(anon)'}:${f.lineNumber}`
  }
  const out: { at: number; ms: number; self: Map<string, number>; incl: Map<string, number> }[] = []
  let cur: (typeof out)[number] | null = null
  let at = 0
  p.samples.forEach((id, i) => {
    const dt = (p.timeDeltas[i + 1] ?? 0) / 1000
    if (/^\((idle|root)\)/.test(label(id))) cur = null
    else {
      if (!cur) out.push((cur = { at, ms: 0, self: new Map(), incl: new Map() }))
      cur.ms += dt
      cur.self.set(label(id), (cur.self.get(label(id)) ?? 0) + dt)
      const seen = new Set<string>()
      for (let x: number | undefined = id; x !== undefined; x = parent.get(x)) seen.add(label(x))
      for (const k of seen) cur.incl.set(k, (cur.incl.get(k) ?? 0) + dt)
    }
    at += dt
  })
  const top = (m: Map<string, number>, n: number): string =>
    [...m].filter(([k]) => !/^\((root)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', ')
  return out.filter((x) => x.ms > ms).sort((a, b) => b.ms - a.ms).slice(0, 6)
    .map((x) => `${x.ms.toFixed(0)}ms @${x.at.toFixed(0)} SELF ${top(x.self, 6)} | IN ${top(x.incl, 14)}`)
}

async function traced(cdp: CDPSession, act: () => Promise<void>): Promise<{ sum: Record<string, number>; tasks: number[] }> {
  const events: Ev[] = []
  const on = (e: { value: Ev[] }): void => void events.push(...e.value)
  cdp.on('Tracing.dataCollected', on as never)
  await cdp.send('Tracing.start', {
    traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'toplevel'], excludedCategories: ['*'] },
    transferMode: 'ReportEvents'
  } as never)
  await act()
  const done = new Promise<void>((r) => cdp.once('Tracing.tracingComplete', () => r()))
  await cdp.send('Tracing.end')
  await done
  cdp.off('Tracing.dataCollected', on as never)
  const mains = events.filter((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain')
  const load = (m: Ev): number => events.filter((e) => e.pid === m.pid && e.tid === m.tid && e.name === 'Layout').length
  const main = mains.sort((a, b) => load(b) - load(a))[0]
  const sum: Record<string, number> = {}
  const tasks: number[] = []
  for (const e of events) {
    if (!main || e.pid !== main.pid || e.tid !== main.tid || e.ph !== 'X' || !e.dur) continue
    if (e.name === 'RunTask') tasks.push(e.dur / 1000)
    if (/^(RunTask|FunctionCall|UpdateLayoutTree|Layout|PrePaint|Paint|Layerize|Commit|MinorGC|MajorGC)$/.test(e.name))
      sum[e.name] = (sum[e.name] ?? 0) + e.dur / 1000
  }
  for (const k of Object.keys(sum)) sum[k] = Math.round(sum[k])
  return { sum, tasks }
}

test('scrolling a real chat while agents stream', async () => {
  test.skip(process.env.PERF !== '1' || !DATA, 'set PERF=1 and COVE_PERF_DATA')
  test.setTimeout(240_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-scroll-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = join(tmp, 'claude')
  writeFileSync(fake, FAKE_STREAM)
  chmodSync(fake, 0o755)
  const home = join(tmp, 'home')
  mkdirSync(home)
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: [
      process.env.PERF_APP_MAIN || join(__dirname, '..', '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      HOME: home,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: fake,
      COVE_NO_GIT_FETCH: '1',
      COVE_E2E_TRUE_SIGHT: '1',
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await ev(app, ({ BrowserWindow, BaseWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1600, 1050)
      w.webContents.setBackgroundThrottling(false)
      w.setOpacity(0)
      w.setIgnoreMouseEvents(true)
      w.setAlwaysOnTop(true, 'floating')
      BaseWindow.prototype.showInactive.call(w)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const info = await page.evaluate(
      async ({ name, title }) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        const live = st.sessions.filter((s) => s.status !== 'closed')
        const byMsgs = [...live].sort((a, b) => (b.messages ?? 0) - (a.messages ?? 0))
        const pick = (title && live.find((s) => s.title.includes(title))) || byMsgs[0]
        return { ws: w.id, main: st.chatId, agent: pick.chatId, others: live.filter((s) => s.chatId !== pick.chatId).map((s) => s.chatId) }
      },
      { name: PROJECT, title: AGENT }
    )
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first()
    await row.locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    for (const id of info.others.slice(0, STREAM))
      await page.evaluate((c) => void window.cove.conductorSend(c, 'Keep going.'), id)
    await page.waitForTimeout(2500)
    const cdp = await page.context().newCDPSession(page)

    const measure = async (name: string, chatId: string): Promise<void> => {
      const sel = `.easy-chat[data-chat-view="${chatId}"] .easy-scroll`
      await expect(page.locator(sel)).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(1500)
      if (OUT)
        for (const dark of [false, true]) {
          await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
          await page.waitForTimeout(250)
          await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
        }
      for (const [leg, dy] of [
        // The recording's path: up through the last reports, back down, up again, then far up.
        ['1-up', -3600],
        ['2-down', 3600],
        ['3-far-up', -DISTANCE],
        ['4-far-down', DISTANCE],
        ['5-up-again', -DISTANCE]
      ] as const) {
        await startScrollSampling(page, sel)
        if (PROFILE) {
          await cdp.send('Profiler.enable')
          await cdp.send('Profiler.setSamplingInterval', { interval: 500 })
          await cdp.send('Profiler.start')
          await ev(app, () => {
            const { Session } = process.getBuiltinModule('node:inspector') as typeof import('node:inspector')
            const g = globalThis as unknown as { __prof: InstanceType<typeof Session> }
            g.__prof = new Session()
            g.__prof.connect()
            g.__prof.post('Profiler.enable')
            g.__prof.post('Profiler.setSamplingInterval', { interval: 500 })
            g.__prof.post('Profiler.start')
          })
        }
        const t = await traced(cdp, () => wheelScroll(page, sel, dy))
        if (PROFILE) {
          const { profile } = (await cdp.send('Profiler.stop')) as { profile: Profile }
          const main = await ev(app, () => new Promise<Profile>((r) => {
            const g = globalThis as unknown as { __prof: import('node:inspector').Session }
            g.__prof.post('Profiler.stop', (_e, x) => { r(x.profile as never); g.__prof.disconnect() })
          }))
          for (const l of longStretches(profile, 12)) console.log(`PAGE ${name} ${leg}`, l)
          for (const l of longStretches(main, 12)) console.log(`APP ${name} ${leg}`, l)
        }
        const frames = await stopScrollSampling(page)
        const j = judgeScroll(frames)
        const long = (ms: number): number => t.tasks.filter((x) => x > ms).length
        console.log(`SCROLL ${name} ${leg}`, JSON.stringify({ ...j, jumps: j.jumps.slice(0, 6), jumpCount: j.jumps.length, taskOver16: long(16.7), taskOver8: long(8.3), maxTask: Math.round(Math.max(0, ...t.tasks)), ms: t.sum }))
        if (OUT) writeFileSync(join(OUT, `${name}-${leg}.json`), JSON.stringify({ judged: j, frames, sum: t.sum }))
      }
    }

    if (VIEWS.includes('main')) await measure('main', info.main)
    if (VIEWS.includes('agent')) {
      await panel.locator(`.cr[data-chat="${info.agent}"] .cr-open`).first().dispatchEvent('click')
      await measure('agent', info.agent)
    }
    if (VIEWS.includes('running')) {
      // The same agent, writing its own reply below while its chat is read further up.
      await page.evaluate((c) => void window.cove.conductorSend(c, 'Keep going.'), info.agent)
      await page.waitForTimeout(1500)
      await measure('running', info.agent)
    }
    if (VIEWS.includes('chat')) {
      // The longest plain chat of the store, as a full chat of its own.
      const plain = await page.evaluate(async () => {
        const tree = await window.cove.storeTree()
        return tree.flatMap((g) => g.workspaces).flatMap((w) => (w.chats ?? []).map((c) => ({ ws: w.id, id: c.id, title: c.title ?? '' })))
      })
      console.log('SCROLL plain chats', plain.length)
      const chat = page.locator('.sidebar [data-chat-id], .sidebar .sidebar-chat').first()
      if (await chat.count()) {
        await chat.click()
        await page.waitForTimeout(1500)
        const id = await page.locator('.easy-chat:visible').first().getAttribute('data-chat-view')
        if (id) await measure('chat', id)
      }
    }
  } finally {
    await app.close().catch(() => undefined)
    rmSync(tmp, { recursive: true, force: true })
  }
})
