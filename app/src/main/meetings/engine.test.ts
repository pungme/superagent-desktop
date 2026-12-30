import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RATE, type MeetingEvent } from '../../shared/meetings'
import { appPaths, readData } from '../user-app-files'
import { CLAUDE_BARE, CODEX_BARE, whyNot } from './agent'
import { Meetings, type Answer, type EngineDeps } from './engine'
import { forgetOld, readOld } from './old'
import { MeetingStore, mendWav, readWav } from './store'

/** Stands in for native/dictate: one line for every second it hears, "crash" when told to. */
const SPEECH = `#!${process.execPath}
const fs = require('fs'), a = process.argv
const out = (o) => fs.writeSync(1, JSON.stringify(o) + '\\n')
const f = a.indexOf('--transcribe')
if (f > 0) {
  const secs = (fs.statSync(a[f + 1]).size - 44) / 32000
  for (let s = Number(a[a.indexOf('--from') + 1]); s < secs - 0.05; s = Math.floor(s + 1.0001)) out({ t: 'segment', from: s, to: Math.min(secs, Math.floor(s + 1.0001)), text: 'file ' + Math.floor(s) })
  out({ t: 'final' }); process.exit(0)
}
let buf = Buffer.alloc(0), n = 0, told = 0
process.stdin.on('data', (c) => {
  buf = Buffer.concat([buf, c])
  while (buf.length >= 5) {
    const kind = String.fromCharCode(buf[0]), len = buf.readUInt32LE(1)
    if (buf.length < 5 + len) return
    buf = buf.subarray(5 + len)
    if (kind === 'S') out({ t: 'ready' })
    if (kind === 'A') { n += len / 4; while (told + 1 <= n / 16000) { out({ t: 'segment', from: told, to: told + 1, text: 'live ' + told }); told++ } }
    if (kind === 'E') { out({ t: 'final' }) }
    if (process.env.DIE_AFTER && told >= Number(process.env.DIE_AFTER)) process.exit(3)
  }
})
`
const CALL = `#!${process.execPath}
process.stderr.write(JSON.stringify({ t: 'ready' }) + '\\n')
const loud = Buffer.alloc(3200); for (let i = 0; i < 1600; i++) loud.writeInt16LE(i % 20 < 10 ? 9000 : -9000, i * 2)
setInterval(() => process.stdout.write(loud), 20)
process.stdin.on('end', () => process.exit(0)).resume()
`
const second = (amp = 8000): Int16Array => Int16Array.from({ length: RATE }, (_, i) => (i % 40 < 20 ? amp : -amp))
const ANSWER = JSON.stringify({ title: 'Live test', summary: [{ text: 'It was tested.', at: [0] }], decisions: [{ text: 'Go', at: [1], quote: 'live 1' }], todos: [], questions: [] })

let dir: string
let events: MeetingEvent[]
let all: Meetings[] = []
const made = (m: Meetings): Meetings => (all.push(m), m)
const bin = (name: string, body: string): string => {
  const p = join(dir, name)
  writeFileSync(p, body)
  chmodSync(p, 0o755)
  return p
}
const make = (d: Partial<EngineDeps> = {}, answer: Answer | ((p: string) => Answer) = { ok: true, text: ANSWER, by: 'claude' }): Meetings =>
  made(new Meetings(new MeetingStore(join(dir, 'meetings')), {
    speech: bin('speech', SPEECH), callSound: null, tell: (e) => void events.push(e),
    ask: async (p) => (typeof answer === 'function' ? answer(p) : answer), ...d
  }))
const until = (f: () => unknown): Promise<unknown> => vi.waitFor(() => { if (!f()) throw new Error('not yet') }, { timeout: 8000, interval: 15 })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'meetings-'))
  events = []
})
afterEach(() => {
  delete process.env.DIE_AFTER
  for (const m of all.splice(0)) m.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('recording', () => {
  it('Stop leads to the minutes by itself, and each step is told', async () => {
    const m = make()
    const { id } = m.start({ lang: 'en-US', call: false })
    for (let i = 0; i < 4; i++) m.add(id, second())
    await until(() => m.store.lines(id).length === 4)
    await m.stop(id)
    const x = m.store.get(id)!
    expect(x).toMatchObject({ step: 'ready', title: 'Live test', by: 'claude', seconds: 4 })
    expect(x.minutes!.decisions[0].at).toEqual([1])
    expect(x.levels.length).toBe(4)
    expect(events.some((e) => e.t === 'progress' && e.step === 'minutes')).toBe(true)
  })

  it('a crash loses nothing that was written: sound, words, and it goes on from there', async () => {
    const a = make()
    const { id } = a.start({ lang: 'en-US', call: false })
    for (let i = 0; i < 7; i++) a.add(id, second())
    await until(() => a.store.lines(id).length === 7)
    // Killed: nothing is closed, the header is behind, a line and a sample are cut in half.
    const wav = a.store.path(id, 'audio.wav')
    appendFileSync(wav, Buffer.alloc(32001, 1))
    appendFileSync(a.store.path(id, 'words.jsonl'), '{"from":7,"to":8,"te')
    expect(readFileSync(wav).readUInt32LE(40)).toBeLessThan(7 * 32000)

    let asked = 0
    const b = make({}, () => (asked++, { ok: true, text: ANSWER, by: 'claude' }))
    await Promise.all(b.resume())
    const x = b.store.get(id)!
    expect(x).toMatchObject({ step: 'ready', cut: true, problem: { fix: 'minutes' } })
    expect(x.seconds).toBeCloseTo(8, 2)
    expect(readFileSync(wav).readUInt32LE(40)).toBe(8 * 32000)
    expect(new MeetingStore(join(dir, 'meetings')).lines(id).map((l) => l.text)).toEqual([...Array.from({ length: 7 }, (_, i) => `live ${i}`), 'file 7'])
    // The words go to an agent only once the person asks for the minutes.
    expect(asked).toBe(0)
    b.again(id, 'minutes')
    await until(() => b.store.get(id)!.minutes)
    expect(b.store.get(id)!.cut).toBeUndefined()
  })

  it('the speech engine dying in the middle costs neither sound nor words', async () => {
    process.env.DIE_AFTER = '2'
    const m = make()
    const { id } = m.start({ lang: 'en-US', call: false })
    for (let i = 0; i < 3; i++) m.add(id, second())
    await until(() => m.store.lines(id).length >= 2)
    delete process.env.DIE_AFTER
    await new Promise((r) => setTimeout(r, 900))
    m.add(id, second())
    await m.stop(id)
    const x = m.store.get(id)!
    expect(x.seconds).toBe(4)
    expect(x.heardTo).toBe(4)
    expect(m.store.lines(id).map((l) => Math.round(l.from))).toEqual([0, 1, 2, 3])
  })

  it('a press that was no meeting leaves nothing', async () => {
    const m = make()
    const { id } = m.start({ lang: 'en-US', call: false })
    m.add(id, second().subarray(0, 4000))
    await m.stop(id)
    expect(readdirSync(m.store.root)).toEqual([])
  })

  it('one at a time', () => {
    const m = make()
    m.start({ lang: 'en-US', call: false })
    expect(() => m.start({ lang: 'en-US', call: false })).toThrow()
    m.close()
  })

  it('the others in the call are mixed in and their lines are told apart', async () => {
    const m = make({ callSound: bin('call', CALL) })
    const { id } = m.start({ lang: 'en-US', call: true })
    const quiet = new Int16Array(4000)
    await until(() => (m.add(id, quiet), events.some((e) => e.t === 'call' && (e.level ?? 0) > 30)))
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 60))
      m.add(id, quiet)
    }
    await m.stop(id)
    expect(m.store.lines(id).some((l) => l.side === 'call')).toBe(true)
    expect(readWav(m.store.path(id, 'audio.wav'), 0, 60).some((v) => v > 0.2)).toBe(true)
  })

  it('a call that cannot be heard is said, and the microphone goes on', async () => {
    const m = make({ callSound: bin('call', `#!/bin/sh\necho '{"t":"error","message":"No sound from this Mac"}' >&2\n`) })
    const { id } = m.start({ lang: 'en-US', call: true })
    await until(() => events.some((e) => e.t === 'call' && e.level === null && e.why === 'No sound from this Mac'))
    m.add(id, second())
    m.add(id, second())
    await m.stop(id)
    expect(m.store.get(id)!.seconds).toBe(2)
  })
})

describe('when the minutes do not come', () => {
  it('the recording and its words stay, and one button tries only the minutes again', async () => {
    let good = false
    const m = make({}, () => (good ? { ok: true, text: ANSWER, by: 'claude' } : whyNot('Claude', 'usage limit reached')))
    const { id } = m.start({ lang: 'en-US', call: false })
    for (let i = 0; i < 3; i++) m.add(id, second())
    await m.stop(id)
    expect(m.store.get(id)!.problem).toMatchObject({ fix: 'minutes' })
    expect(m.store.lines(id).length).toBe(3)
    good = true
    m.again(id, 'minutes')
    await until(() => m.store.get(id)!.minutes)
    expect(m.store.lines(id).length).toBe(3)
  })
  it('an answer that is no minutes is asked for once more, then said', async () => {
    let n = 0
    const m = make({}, () => (n++, { ok: true, text: 'I ran the command.', by: 'claude' }))
    const x = m.addNotes('We keep the prices.')!
    await until(() => m.store.get(x.id)!.problem)
    expect(n).toBe(2)
    expect(m.store.get(x.id)!.minutes).toBeUndefined()
  })
  it('the minutes appear part by part', async () => {
    const m = make({
      ask: async (_p, _s, soFar) => {
        for (let i = 40; i < ANSWER.length; i += 40) {
          soFar(ANSWER.slice(0, i))
          await new Promise((r) => setTimeout(r, 270))
        }
        return { ok: true, text: ANSWER, by: 'claude' }
      }
    })
    m.addNotes('live 0\nlive 1')
    await until(() => events.some((e) => e.t === 'part' && e.minutes.summary.length === 1))
  })
})

describe('deleting', () => {
  it('takes the sound, the words and the minutes', async () => {
    const m = make()
    const { id } = m.start({ lang: 'en-US', call: false })
    m.add(id, second())
    m.add(id, second())
    m.remove(id)
    expect(existsSync(m.store.dir(id))).toBe(true) // never while it records
    await m.stop(id)
    m.remove(id)
    expect(existsSync(m.store.dir(id))).toBe(false)
    expect(m.store.search('live')).toEqual([])
  })
})

describe('what was kept in the Meetings page before', () => {
  const old = (): ReturnType<typeof appPaths> => {
    const p = appPaths(dir, 'abcdefghijkl')
    mkdirSync(p.files, { recursive: true })
    writeFileSync(p.data, JSON.stringify({
      'd:meetings': JSON.stringify([{ id: 'm1', title: 'Menu', date: '2026-11-03', notes: 'Soup stays.\nMara orders plates.', sorted: true }]),
      'd:items': JSON.stringify([{ id: 'i1', meeting: 'm1', kind: 'todo', text: 'Order plates', who: 'Mara', quote: 'Mara orders plates.', done: true }, { id: 'i2', kind: 'todo', text: 'Loose one' }]),
      other: 'x'
    }))
    return p
  }
  it('comes into the list once, with its marks', () => {
    const p = old()
    const s = new MeetingStore(join(p.dir, 'meetings'))
    expect(readOld(p, s)).toBe(2)
    expect(readOld(p, s)).toBe(0)
    const m = s.get('old-m1')!
    expect(m).toMatchObject({ title: 'Menu', source: 'notes', step: 'ready' })
    expect(m.minutes!.todos[0]).toMatchObject({ who: 'Mara', at: [1], done: true })
    expect(s.search('soup')[0].id).toBe('old-m1')
  })
  it('deleted here, it is gone there too, and nothing else is', () => {
    const p = old()
    const s = new MeetingStore(join(p.dir, 'meetings'))
    readOld(p, s)
    s.remove('old-m1')
    forgetOld(p, 'old-m1')
    expect(readFileSync(p.data, 'utf8')).not.toMatch(/Soup|plates/)
    expect(readData(p).other).toBe('x')
    expect(readFileSync(p.data, 'utf8')).toMatch(/Loose one/)
  })
})

describe('the run that reads the transcript', () => {
  it('has no tools, no settings and no servers', () => {
    const at = CLAUDE_BARE.indexOf('--tools')
    expect(CLAUDE_BARE[at + 1]).toBe('')
    expect(CLAUDE_BARE).toEqual(expect.arrayContaining(['--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']))
    expect(CLAUDE_BARE[CLAUDE_BARE.indexOf('--setting-sources') + 1]).toBe('')
    expect(CLAUDE_BARE.join(' ')).not.toMatch(/dangerously|bypass|allowed-?tools|mcp-config [^-]/i)
    expect(CODEX_BARE).toMatchObject({ 'features.shell_tool': 'false', 'features.unified_exec': 'false', web_search: '"disabled"', mcp_servers: '{}' })
  })
})

it('a cut file is mended to a whole number of samples', () => {
  const p = join(dir, 'x.wav')
  writeFileSync(p, Buffer.alloc(44 + 32000))
  truncateSync(p, 44 + 31999)
  expect(mendWav(p)).toBeCloseTo(31998 / 32000, 5)
})
