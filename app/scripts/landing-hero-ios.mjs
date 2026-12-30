// The landing hero's iPhone pictures: the real iPhone app in its demo mode, with the same made-up projects as the Mac window.
// Run: node scripts/landing-hero-ios.mjs <simulator udid> <out folder> [step,step] [agents] (the app is installed on it already)
// Its demo mode has names of its own; -otherName, HERO_T1, HERO_T2 and HERO_AGENTS are local edits to Connection.swift's harness, never committed.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { projects, steps, settled } from './landing-hero-scenes.mjs'

const [udid, to, only, screen] = process.argv.slice(2), out = resolve(to), tmp = mkdtempSync(join(tmpdir(), 'hero-ios-'))
mkdirSync(out, { recursive: true })
const sim = (...a) => execFileSync('xcrun', ['simctl', ...a], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const now = Date.now(), app = 'dev.pungme.superagent.ios'
const BRIEFS = [['It fails since Monday. Find out why and fix it', 'Follow the system, on its own branch', 'Profile it first, then fix the cause'], ['Group the 14 receipts, then email Marta', 'Seven dinners and one shopping list']]
const wire = (project, list) => list.map((a, n) => ({ chatId: `${project ? 'h' : 's'}${a.i}`, ticket: 101 + a.i, title: projects[project].chats[a.i], summary: a.summary || a.latest || '', preview: a.latest, icon: a.icon, branch: a.branch, files: a.files, messages: a.messages, progress: a.progress, ask: a.ask, approval: a.approval,
  status: a.state === 'working' || a.state === 'needs-you' ? a.state : 'idle', state: a.state, updatedAt: now - n * 1000 }))
// A message sent while Main still works waits at the end of the chat: each new one starts after the turn before has ended.
const events = (step) => step.talk.flatMap((x, n) => 'start' in x
  ? [{ kind: 'tool', id: `t${n}`, name: 'mcp__cove-browser__conductor_spawn_session', detail: BRIEFS[step.project][x.start], route: { ticket: 101 + x.start, title: projects[step.project].chats[x.start] } }]
  : [...(n && x.msg.role === 'user' ? [{ kind: 'turn_end', subtype: 'success' }] : []), { kind: x.msg.role, id: x.msg.id, text: x.msg.text, ...(x.msg.role === 'user' ? { images: [], from: 'desktop' } : {}) }])
  .map((data, n) => ({ seq: n + 1, ts: now - (60 - n) * 1000, chatId: 'cm', data }))
sim('status_bar', udid, 'override', '--time', '9:41', '--batteryState', 'discharging', '--batteryLevel', '100', '--wifiBars', '3', '--cellularBars', '4')
// The app shows real clock times: a time zone in which it is 9:41 now.
const d = new Date(), off = ((9 * 60 + 41 - d.getUTCHours() * 60 - d.getUTCMinutes() + 720 + 1440) % 1440) - 720
process.env.SIMCTL_CHILD_TZ = `GMT${off < 0 ? '-' : '+'}${String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')}${String(Math.abs(off) % 60).padStart(2, '0')}`
const cache = join(sim('get_app_container', udid, app, 'data').toString().trim(), 'Library/Application Support/cache/harness')
const before = sim('ui', udid, 'appearance').toString().trim()
try {
  for (const theme of ['light', 'dark']) {
    sim('ui', udid, 'appearance', theme)
    for (const step of steps.filter((s) => (only ? only.split(',').includes(s.id) : !['jobs', 'tests-pass', 'dinners-change', 'dinners-changed'].includes(s.id)))) {
      const at = step.project, states = join(tmp, 'states.json'), log = join(tmp, 'events.json')
      writeFileSync(states, JSON.stringify({ 'w-site': wire(at, step.agents), 'w-api': wire(1 - at, settled[1 - at]) })); writeFileSync(log, JSON.stringify(events(step)))
      // The last step's conversation is kept on the simulator by the demo mode: start clean.
      try { sim('terminate', udid, app) } catch {}
      rmSync(cache, { recursive: true, force: true })
      if (screen) process.env.SIMCTL_CHILD_HERO_AGENTS = '1' // the project's agents screen instead of Main
      process.env.SIMCTL_CHILD_HERO_T1 = projects[at].chats[0]; process.env.SIMCTL_CHILD_HERO_T2 = projects[at].chats[1]
      process.env.SIMCTL_CHILD_CONDUCTOR_STATES = states; process.env.SIMCTL_CHILD_CONDUCTOR_EVENTS = log
      sim('launch', '--terminate-running-process', udid, app, '-sidebarHarness', '-withConductor', '-conductorMac', '-siteName', projects[at].name, '-otherName', projects[1 - at].name, '-openChat', 'cm', '-tab', 'projects', '-sidebar.mode', 'projects')
      await wait(screen ? 4500 : 3200)
      sim('io', udid, 'screenshot', join(out, `ios-${step.id}${screen ? '-agents' : ''}-${theme}.png`))
    }
  }
} finally { sim('terminate', udid, app); sim('ui', udid, 'appearance', before); sim('status_bar', udid, 'clear') }
