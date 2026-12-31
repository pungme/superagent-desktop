// The landing hero's iPhone pictures: the real iPhone app in its demo mode, with the same made-up projects as the Mac window.
// Run: node scripts/landing-hero-ios.mjs <simulator udid> <out folder> [step,step] [agents] (the app is installed on it already)
// Its demo mode has names of its own; -otherName, HERO_T1, HERO_T2 and HERO_AGENTS are local edits to Connection.swift's harness, never committed.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { projects, steps, settled, everyday, chats } from './landing-hero-scenes.mjs'

const [udid, to, only, screen] = process.argv.slice(2), out = resolve(to), tmp = mkdtempSync(join(tmpdir(), 'hero-ios-'))
mkdirSync(out, { recursive: true })
// The pictures in the replies. The demo mode reads two files from the app's folder: one for a path that ends in full-page.png, one for all others.
const pics = join(tmp, 'pics'); execFileSync(process.execPath, [join(import.meta.dirname, 'landing-hero-pictures.mjs'), pics])
const TALL = 'delivered', real = (text) => text.replace(/\(pic:(\w+)\)/g, (_, n) => `(/work/${n === TALL ? 'full-page' : n}.png)`)
const said = (before) => before.flatMap((text, n) => (n % 2 ? [{ kind: 'assistant', id: `b${n}`, text }, { kind: 'turn_end', ok: true, subtype: 'success' }] : [{ kind: 'user', id: `b${n}`, text, images: [], from: 'desktop' }]))
const give = (names) => { for (const n of names) copyFileSync(join(pics, n + '.png'), join(docsDir(), n === TALL ? 'harness-tall.png' : 'harness-wide.png')) }
const sim = (...a) => execFileSync('xcrun', ['simctl', ...a], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const now = Date.now(), app = 'dev.pungme.superagent.ios'
const BRIEFS = [['It fails since Monday. Find out why and fix it', 'Follow the system, on its own branch', 'Profile it first, then fix the cause'], []]
const wire = (project, list) => list.map((a, n) => ({ chatId: `${project ? 'h' : 's'}${a.i}`, ticket: 101 + a.i, title: projects[project].chats[a.i], summary: a.summary || a.latest || '', preview: a.latest, icon: a.icon, branch: a.branch, files: a.files, messages: a.messages, progress: a.progress, ask: a.ask, approval: a.approval,
  status: a.state === 'working' || a.state === 'needs-you' ? a.state : 'idle', state: a.state, updatedAt: now - n * 1000 }))
// A message sent while Main still works waits at the end of the chat: each new one starts after the turn before has ended.
const events = (step) => step.talk.flatMap((x, n) => 'start' in x
  ? [{ kind: 'tool', id: `t${n}`, name: 'mcp__cove-browser__conductor_spawn_session', detail: BRIEFS[step.project][x.start], route: { ticket: 101 + x.start, title: projects[step.project].chats[x.start] } }]
  : [...(n && x.msg.role === 'user' ? [{ kind: 'turn_end', subtype: 'success' }] : []), { kind: x.msg.role, id: x.msg.id, text: real(x.msg.text), ...(x.msg.role === 'user' ? { images: [], from: 'desktop' } : {}) }])
  .map((data, n) => ({ seq: n + 1, ts: now - (60 - n) * 1000, chatId: 'cm', data }))
sim('status_bar', udid, 'override', '--time', '9:41', '--batteryState', 'discharging', '--batteryLevel', '100', '--wifiBars', '3', '--cellularBars', '4')
// The app shows real clock times: a time zone in which it is 9:40 now, so 9:41 at the latest in the picture.
const clock = () => { const d = new Date(), off = ((9 * 60 + 40 - d.getUTCHours() * 60 - d.getUTCMinutes() + 720 + 1440) % 1440) - 720
process.env.SIMCTL_CHILD_TZ = `GMT${off < 0 ? '-' : '+'}${String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')}${String(Math.abs(off) % 60).padStart(2, '0')}` }
clock()
// The everyday chat: a normal chat in its own project, from a file the demo mode reads (-realChat).
const p = everyday, tool = (id, name, detail) => ({ kind: 'tool', id, name, detail }), did = (toolId) => ({ kind: 'tool_result', toolId, ok: true, summary: 'ok' })
const reading = [...said(p.before), { kind: 'user', id: 'u1', text: p.asks, images: [], from: 'desktop' }, { kind: 'assistant', id: 'a1', text: p.first }, ...Array.from({ length: 14 }, (_, i) => [tool(`r${i}`, 'Read', `receipt-${i + 1}.jpg`), ...(i < 13 ? [did(`r${i}`)] : [])]).flat()]
const asking = [...reading, did('r13'), tool('w', 'Write', `${p.title}.pdf`), did('w'), { kind: 'assistant', id: 'a2', text: real(p.ready) }, tool('m', 'mcp__cove-browser__mail_send', p.mail.to),
  { kind: 'approval', id: 'g', toolName: 'mcp__cove-browser__mail_send', preview: p.preview, approvalKind: 'permission', expiresAt: now + 6e5, line: `Wants to send an email to ${p.mail.to}`, risk: 'sends an email' }]
const sent = [...asking, { kind: 'approval_end', id: 'g', outcome: 'approved', by: 'desktop' }, did('m'), { kind: 'assistant', id: 'a3', text: p.sent }, { kind: 'turn_end', ok: true, subtype: 'success' }]
// Each chat step: what has happened so far, and which project and chat it is in.
const chat = Object.fromEntries(Object.entries({ receipts: reading, 'send-ask': asking, sent }).map(([id, events]) => [id, { events, title: p.title, project: p.project, done: id === 'sent', pics: ['report'] }]))
for (const c of chats) {
  const at = c.phone ?? 0, first = c.chats ? c.chats[at] : c, names = [...JSON.stringify(c.turns).matchAll(/\(pic:(\w+)\)/g)].map((m) => m[1]), so = [...said(first.before), { kind: 'user', id: 'u1', text: first.asks, images: [], from: 'desktop' }]
  let n = 0, open = null
  const line = ([name, input], ends) => { const id = `x${++n}`; so.push(tool(id, name, input.file_path?.split('/').pop() || input.text || input.command || '')); if (ends) so.push(did(id)); else open = id }
  for (const t of c.turns) {
    const one = t.in ? t.in[at] : t
    if (t.press) so.push({ kind: 'user', id: `u${++n}`, text: t.press, images: [], from: 'desktop' })
    if (open) { so.push(did(open)); open = null }
    for (const d of one.does || []) line(d, true)
    so.push({ kind: 'assistant', id: `a${++n}`, text: real(one.says) })
    if (one.then) line(one.then); else so.push({ kind: 'turn_end', ok: true, subtype: 'success' })
    chat[t.id] = { events: [...so], title: first.title, project: c.project, done: !one.then, pics: names }
  }
}
const docsDir = () => join(sim('get_app_container', udid, app, 'data').toString().trim(), 'Documents')
const cache = join(sim('get_app_container', udid, app, 'data').toString().trim(), 'Library/Application Support/cache/harness')
const before = sim('ui', udid, 'appearance').toString().trim()
try {
  for (const theme of ['light', 'dark']) {
    sim('ui', udid, 'appearance', theme)
    for (const step of steps.filter((s) => (only ? only.split(',').includes(s.id) : !['jobs', 'tests-pass', 'dinners-change', 'dinners-changed'].includes(s.id)))) {
      const at = step.project, states = join(tmp, 'states.json'), log = join(tmp, 'events.json')
      writeFileSync(states, JSON.stringify({ 'w-site': wire(at, step.agents), 'w-api': wire(1 - at, settled[1 - at]) })); writeFileSync(log, JSON.stringify(events(step)))
      give(['settings'])
      // The last step's conversation is kept on the simulator by the demo mode: start clean.
      try { sim('terminate', udid, app) } catch {}
      rmSync(cache, { recursive: true, force: true })
      if (screen) process.env.SIMCTL_CHILD_HERO_AGENTS = '1' // the project's agents screen instead of Main
      process.env.SIMCTL_CHILD_HERO_T1 = projects[at].chats[0]; process.env.SIMCTL_CHILD_HERO_T2 = projects[at].chats[1]
      process.env.SIMCTL_CHILD_CONDUCTOR_STATES = states; process.env.SIMCTL_CHILD_CONDUCTOR_EVENTS = log
      sim('launch', '--terminate-running-process', udid, app, '-sidebarHarness', '-withConductor', '-conductorMac', '-siteName', projects[at].name, '-otherName', projects[1 - at].name, '-openChat', 'cm', '-tab', 'projects', '-sidebar.mode', 'projects', '-draft:cm', '') // no leftover words in the message box
      await wait(+process.env.HERO_HOLD || 9000) // the chat opens over the start screen; on a busy Mac that takes a while (HERO_HOLD: time to scroll it by hand)
      sim('io', udid, 'screenshot', join(out, `ios-${step.id}${screen ? '-agents' : ''}-${theme}.png`))
    }
    for (const id of Object.keys(chat).filter((x) => !only || only.split(',').includes(x))) {
      const file = join(docsDir(), 'realchat.json')
      try { sim('terminate', udid, app) } catch {}
      give(chat[id].pics)
      // The turn is a few seconds old when the picture is taken, as in the Mac window.
      clock(); writeFileSync(file, JSON.stringify(chat[id].events.map((data, n, all) => ({ seq: n + 1, ts: Date.now() + 5000 - (all.length - n) * 100, chatId: 'c1', data }))))
      // -hang.chats: a slow start on a busy Mac makes the app call the chat frozen and say so above it; it starts with no such memory.
      // -withAsk: the demo mode's chat is not at work (its own words are replaced by the file).
      sim('launch', '--terminate-running-process', udid, app, '-sidebarHarness', '-realChat', '-openChat', 'c1', '-chatTitle', chat[id].title, '-siteName', chat[id].project, '-tab', 'projects', '-sidebar.mode', 'projects', '-permissionMode', 'ask', '-noKeyboard', '-hang.chats', '{}', '-draft:c1', '', ...(chat[id].done ? ['-withAsk'] : []))
      await wait(+process.env.HERO_HOLD || 9000) // the chat opens over the start screen; on a busy Mac that takes a while (HERO_HOLD: time to scroll it by hand)
      sim('io', udid, 'screenshot', join(out, `ios-${id}-${theme}.png`)); rmSync(file, { force: true })
    }
  }
} finally { sim('terminate', udid, app); sim('ui', udid, 'appearance', before); sim('status_bar', udid, 'clear') }
