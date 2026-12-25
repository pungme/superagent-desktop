import type { ElectronApplication } from '@playwright/test'
import { join } from 'path'
import { writeFileSync, readFileSync, readdirSync, statSync } from 'fs'
import { homedir } from 'os'

/**
 * The stand-in \`claude\` that replays real Claude Code sessions as stream-json, shared by the perf
 * specs that need agents streaming (stream-perf, memory-perf).
 */
/** The stand-in: replays one real session log, picked by the agent's own number. */
export const FAKE = `#!${process.execPath}
const fs = require('fs')
const path = require('path')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const dir = process.env.REPLAY_DIR
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
// Each process takes the next log (a counter file), so 15 agents replay 15 different sessions.
const counter = path.join(dir, 'next')
let k = 0
try { k = Number(fs.readFileSync(counter, 'utf8')) || 0 } catch {}
fs.writeFileSync(counter, String(k + 1))
const steps = JSON.parse(fs.readFileSync(path.join(dir, files[k % files.length]), 'utf8'))
const sid = 'replay-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: ['Bash', 'Read', 'Edit'], cwd: process.cwd() })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ev = (event) => out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, uuid: 'u' + Math.random(), event })
let n = 0
async function block(b) {
  // About 70 tokens a second: a delta of ~12 characters every ~40 ms.
  const kind = b.type === 'text' ? 'text_delta' : b.type === 'thinking' ? 'thinking_delta' : b.type === 'tool_use' ? 'input_json_delta' : null
  ev({ type: 'content_block_start', index: 0, content_block: b.type === 'tool_use' ? { type: 'tool_use', id: b.id, name: b.name, input: {} } : { type: b.type, [b.type]: '' } })
  if (kind) {
    const s = b.type === 'tool_use' ? JSON.stringify(b.input ?? {}) : (b.text ?? b.thinking ?? '')
    for (let i = 0; i < s.length; i += 12) {
      const piece = s.slice(i, i + 12)
      ev({ type: 'content_block_delta', index: 0, delta: kind === 'text_delta' ? { type: kind, text: piece } : kind === 'thinking_delta' ? { type: kind, thinking: piece } : { type: kind, partial_json: piece } })
      await sleep(40)
    }
  }
  ev({ type: 'content_block_stop', index: 0 })
}
// Start a little before the session first showed a picture: an agent writing its report with
// screenshots is what a person watches, and what costs main the most.
const firstPic = steps.findIndex((st) => st.role === 'assistant' && st.content.some((b) => b.type === 'text' && (b.text ?? '').includes('![') && (b.text ?? '').includes('](/')))
let from = process.env.REPLAY_FROM_START === '1' || firstPic < 0 ? 0 : Math.max(0, firstPic - 2)
async function run() {
  for (;;) {
    for (const st of steps.slice(from)) {
      if (st.role === 'assistant') {
        const id = 'msg_' + process.pid + '_' + n++
        ev({ type: 'message_start', message: { id, role: 'assistant', model: 'claude-opus-5-5', content: [] } })
        for (const b of st.content) {
          await block(b)
          out({ type: 'assistant', session_id: sid, parent_tool_use_id: null, uuid: 'a' + n, message: { id, role: 'assistant', model: 'claude-opus-5-5', content: [b], usage: { input_tokens: 10, output_tokens: 10 } } })
        }
        ev({ type: 'message_delta', delta: { stop_reason: 'tool_use' } })
        ev({ type: 'message_stop' })
      } else {
        await sleep(st.gap)
        out({ type: 'user', session_id: sid, parent_tool_use_id: null, uuid: 'r' + n, message: { role: 'user', content: st.content } })
      }
    }
    from = 0
  }
}
const note = (w) => fs.appendFileSync(path.join(dir, 'log'), process.pid + ' ' + w + String.fromCharCode(10))
note('spawned ' + files[k % files.length] + ' from ' + from + ' ' + args.join(' ').slice(0, 300))
process.on('uncaughtException', (e) => { note('crash ' + e.stack); process.exit(1) })
let started = false
process.stdin.on('data', () => { if (!started) { started = true; note('started'); void run() } })
setInterval(() => {}, 1000)
`

/** Real sessions, cut to what the stand-in replays: assistant blocks and the tool results with their gaps. */
export function prepareReplays(into: string, want: number): number {
  const src = process.env.REPLAY_SOURCES
  const logs: { f: string; t: number; size: number }[] = []
  const add = (d: string): void => {
    for (const n of readdirSync(d)) {
      if (!n.endsWith('.jsonl')) continue
      const f = join(d, n)
      const s = statSync(f)
      if (s.size > 300_000 && s.size < 60_000_000) logs.push({ f, t: s.mtimeMs, size: s.size })
    }
  }
  if (src) add(src)
  else {
    const root = join(homedir(), '.claude', 'projects')
    for (const d of readdirSync(root)) {
      try {
        add(join(root, d))
      } catch {
        // not a folder
      }
    }
  }
  logs.sort((a, b) => b.t - a.t)
  // Recent sessions, those that showed the most pictures first: the first agent is the one opened,
  // and a chat with screenshots is what a person watches while agents report.
  const recent = logs.slice(0, want * 4).map((l) => ({
    ...l,
    pics: (readFileSync(l.f, 'utf8').match(/!\[[^\]]*\]\(\//g) ?? []).length
  }))
  recent.sort((a, b) => b.pics - a.pics || b.t - a.t)
  let made = 0
  for (const { f } of recent) {
    if (made >= want) break
    const steps: { role: string; content: unknown[]; gap?: number }[] = []
    let last = 0
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line) continue
      let o: {
        type?: string
        timestamp?: string
        isSidechain?: boolean
        message?: { role?: string; content?: unknown }
      }
      try {
        o = JSON.parse(line)
      } catch {
        continue
      }
      if (o.isSidechain || !o.message || !Array.isArray(o.message.content)) continue
      const t = o.timestamp ? Date.parse(o.timestamp) : 0
      if (o.type === 'assistant') {
        steps.push({ role: 'assistant', content: o.message.content as unknown[] })
      } else if (o.type === 'user') {
        const results = (o.message.content as { type?: string }[]).filter(
          (b) => b.type === 'tool_result'
        )
        if (!results.length) continue
        const gap = last && t ? Math.min(6000, Math.max(300, t - last)) : 800
        steps.push({ role: 'user', content: results, gap })
      }
      if (t) last = t
      if (steps.length >= 1500) break
    }
    if (steps.length < 50) continue
    writeFileSync(join(into, `r${String(made).padStart(2, '0')}.json`), JSON.stringify(steps))
    made++
  }
  return made
}

export async function ev<A, R>(
  app: ElectronApplication,
  fn: (e: typeof import('electron'), arg: A) => R | Promise<R>,
  arg?: A
): Promise<R> {
  for (let i = 0; ; i++) {
    try {
      return (await app.evaluate(fn as never, arg as never)) as R
    } catch (e) {
      if (i >= 15 || !String(e).includes('garbage collected')) throw e
      await new Promise((r) => setTimeout(r, 50))
    }
  }
}
