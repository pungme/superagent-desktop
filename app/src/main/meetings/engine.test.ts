import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mayWrite, RATE, type MeetingEvent } from '../../shared/meetings'
import { appPaths, readData } from '../user-app-files'
import { CLAUDE_BARE, CODEX_BARE, CODEX_HARMLESS, whyNot } from './agent'
import { Meetings, type Answer, type EngineDeps } from './engine'
import { forgetOld, readOld } from './old'
import { LiveSpeech, transcribeFile } from './speech'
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
      'd:meetings': JSON.stringify([{ id: 'm1', title: 'Menu', date: '2026-11-03', notes: 'Soup stays.\nMara orders plates.', recap: 'The soup stays.\nNew plates come.', sorted: true }]),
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
    expect(m.minutes!.summary.map((x) => x.text)).toEqual(['The soup stays.', 'New plates come.'])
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

describe('words that could not be made or saved never count as heard', () => {
  const line = `process.stdout.write(JSON.stringify({ t: 'segment', from: 0, to: 1, text: 'Budget' }) + '\\n' + JSON.stringify({ t: 'heard', to: 1 }) + '\\n' + JSON.stringify({ t: 'final' }) + '\\n')`
  const full = (): never => { throw new Error('ENOSPC') }
  it('live: a line that cannot be written is no success, and nothing after it is taken', async () => {
    const p = bin('one', `#!${process.execPath}\nprocess.stdin.on('data', (c) => { if (c.includes(69)) ${line} })`)
    let up = 0
    const live = new LiveSpeech(p, 'en-US', 0, { line: full, upTo: () => up++ }, () => {})
    expect(await live.end(3000)).toBe(false)
    expect(up).toBe(0)
  })
  it('a file: the same, and it says why', async () => {
    let up = 0
    const p = bin('two', `#!${process.execPath}\n${line}`)
    expect(await transcribeFile(p, 'x.wav', { from: 0, lang: 'en-US' }, { line: full, upTo: () => up++ })).toMatch(/disk is full/)
    expect(up).toBe(0)
  })
  it('the first error stays, whatever is said after it', async () => {
    const p = bin('three', `#!${process.execPath}\nfor (const o of [{ t: 'error', message: 'First' }, { t: 'error', message: 'Second' }, { t: 'final' }]) console.log(JSON.stringify(o))`)
    expect(await transcribeFile(p, 'x.wav', { from: 0, lang: 'en-US' }, { line: () => {} })).toBe('First')
  })
  it('a line that is no line of ours is still passed over', async () => {
    const p = bin('four', `#!${process.execPath}\nconsole.log('hello'); console.log('null'); ${line}`)
    const got: string[] = []
    expect(await transcribeFile(p, 'x.wav', { from: 0, lang: 'en-US' }, { line: (l) => void got.push(l.text) })).toBeNull()
    expect(got).toEqual(['Budget'])
  })
  it('Try again goes on from the line that failed, without a gap or a double', async () => {
    const m = make({ speech: bin('dead', '#!/bin/sh\nexit 1\n') })
    const { id } = m.start({ lang: 'en-US', call: false })
    for (let i = 0; i < 4; i++) m.add(id, second())
    // The third line of the file cannot be written.
    const add = m.store.addLine.bind(m.store)
    let n = 0
    const no = vi.spyOn(m.store, 'addLine').mockImplementation((i, l) => (++n === 3 ? full() : add(i, l)))
    ;(m as unknown as { d: EngineDeps }).d.speech = bin('speech', SPEECH)
    await m.stop(id)
    expect(m.store.get(id)).toMatchObject({ step: 'ready', heardTo: 2, problem: { fix: 'words' } })
    expect(m.store.get(id)!.minutes).toBeUndefined()
    no.mockRestore()
    m.again(id, 'words')
    await until(() => m.store.get(id)!.minutes)
    expect(m.store.lines(id).map((l) => l.text)).toEqual(['file 0', 'file 1', 'file 2', 'file 3'])
  })
})

describe('when saving fails', () => {
  /** meeting.json cannot be replaced until this is taken away. */
  const block = (m: Meetings, id: string): string => {
    const p = m.store.path(id, 'meeting.json.new')
    mkdirSync(p)
    return p
  }
  it('what is shown stays what is on disk', () => {
    const m = make()
    const { id } = m.start({ lang: 'en-US', call: false })
    block(m, id)
    expect(() => m.store.change(id, { step: 'words' })).toThrow()
    expect(m.store.get(id)!.step).toBe('recording')
  })
  it('Stop has closed everything before it, says so, and Try again goes on', async () => {
    const m = make()
    const { id } = m.start({ lang: 'en-US', call: false })
    for (let i = 0; i < 3; i++) m.add(id, second())
    const p = block(m, id)
    events = []
    await m.stop(id)
    expect(events[0]).toEqual({ t: 'over', id })
    expect(m.recording).toBeNull()
    expect(m.view(id)).toMatchObject({ step: 'ready', problem: { fix: 'words' } })
    expect(m.rows()[0].problem!.text).toMatch(/kept/)
    rmSync(p, { recursive: true })
    m.again(id, 'words')
    await until(() => m.store.get(id)!.minutes)
    expect(m.store.lines(id).length).toBe(3)
    expect(m.view(id)!.problem).toBeUndefined()
  })
  it('the microphone is closed first also when all is well, and when the window went away', async () => {
    const m = make()
    const { id } = m.start({ lang: 'en-US', call: false })
    m.add(id, second())
    m.add(id, second())
    events = []
    let atOver = ''
    const tell = events.push.bind(events)
    ;(m as unknown as { d: EngineDeps }).d.tell = (e) => { if (e.t === 'over') atOver = m.store.get(id)!.step; tell(e) }
    await m.stop(id, { cut: true })
    expect(atOver).toBe('recording')
    expect(m.store.get(id)).toMatchObject({ step: 'ready', cut: true, problem: { fix: 'minutes' } })
  })
})

describe('after a crash', () => {
  const crashed = (n: number): { id: string; wav: string } => {
    const m = make()
    const { id } = m.start({ lang: 'en-US', call: false })
    for (let i = 0; i < n; i++) m.add(id, second())
    ;(m as unknown as { live: { speech: { kill: () => void } } }).live.speech.kill()
    return { id, wav: m.store.path(id, 'audio.wav') }
  }
  it('a recording that cannot be opened is kept, said, and goes on once it can', async () => {
    const { id, wav } = crashed(3)
    chmodSync(wav, 0o400)
    const b = make()
    b.resume()
    expect(existsSync(wav)).toBe(true)
    expect(b.view(id)!.problem!.text).toMatch(/is kept/)
    chmodSync(wav, 0o600)
    b.again(id, 'words')
    await until(() => b.store.get(id)!.step === 'ready')
    expect(b.store.lines(id).length).toBe(3)
    expect(b.store.get(id)!.cut).toBe(true)
  })
  it('a folder that cannot be looked into is kept', () => {
    const { id, wav } = crashed(2)
    const b = make()
    b.store.get(id)
    b.store.all()
    vi.spyOn(b.store, 'all').mockReturnValue([b.store.get(id)!])
    chmodSync(b.store.dir(id), 0o000)
    b.resume()
    chmodSync(b.store.dir(id), 0o700)
    expect(existsSync(wav)).toBe(true)
  })
  it('a transcript that cannot be read is said, never taken for silence, and nothing is made anew', async () => {
    const a = make()
    const { id } = a.start({ lang: 'en-US', call: false })
    for (let i = 0; i < 3; i++) a.add(id, second())
    await a.stop(id)
    const p = a.store.path(id, 'words.jsonl')
    const [words, minutes] = [readFileSync(p, 'utf8'), a.store.get(id)!.minutes]
    chmodSync(p, 0o000)
    let asked = 0
    const b = make({}, () => (asked++, { ok: true, text: ANSWER, by: 'claude' }))
    expect(b.view(id)).toMatchObject({ unread: true, problem: { fix: 'words' } })
    expect(b.view(id)!.problem!.text).toMatch(/could not be read/)
    expect(b.words(id)).toBeNull()
    expect(b.store.search('live')).toEqual([expect.objectContaining({ id, title: 'Live test' })])
    b.again(id, 'words')
    expect(b.view(id)!.unread).toBe(true)
    chmodSync(p, 0o600)
    b.again(id, 'words')
    expect(b.view(id)).not.toHaveProperty('unread')
    expect(b.view(id)!.problem).toBeUndefined()
    expect(b.words(id)!.length).toBe(3)
    expect([readFileSync(p, 'utf8'), b.store.get(id)!.minutes, asked]).toEqual([words, minutes, 0])
  })
  it('nor when the words are still being written out', async () => {
    const { id } = crashed(2)
    const p = make().store.path(id, 'words.jsonl')
    writeFileSync(p, '{"from":0,"to":1,"text":"live 0"}\n')
    chmodSync(p, 0o000)
    const b = make()
    await Promise.all(b.resume())
    expect(b.view(id)!.problem).toMatchObject({ fix: 'words' })
    chmodSync(p, 0o600)
    expect(readFileSync(p, 'utf8')).toMatch(/live 0/)
    b.again(id, 'words')
    b.again(id, 'words')
    await until(() => b.store.get(id)!.step === 'ready')
    expect(b.store.lines(id).map((l) => l.text)).toEqual(['live 0', 'file 1'])
  })
  it('only one without any sound goes', () => {
    const { id } = crashed(0)
    const b = make()
    b.resume()
    expect(existsSync(b.store.dir(id))).toBe(false)
  })
})

it('the app going to the Trash closes the microphone, and nothing starts in it afterwards', () => {
  const m = make()
  const { id } = m.start({ lang: 'en-US', call: false })
  m.add(id, second())
  events = []
  m.close()
  expect(events).toContainEqual({ t: 'over', id })
  expect(m.recording).toBeNull()
  expect(() => m.start({ lang: 'en-US', call: false })).toThrow()
})

describe('closed, it may be on its way to the Trash', () => {
  const AF = `#!/bin/sh\nwhile [ ! -e "$0.go" ]; do sleep 0.02; done\ncp "$7" "$8"\n`
  const sound = (): string => {
    const m = make({ speech: null })
    const { id } = m.start({ lang: 'en-US', call: false })
    m.add(id, second())
    m.add(id, second())
    m.close()
    const p = join(dir, 'Made up.wav')
    writeFileSync(p, readFileSync(m.store.path(id, 'audio.wav')))
    rmSync(m.store.root, { recursive: true })
    return p
  }
  it('takes no notes and no file: no folder comes back and no agent is asked', async () => {
    const asked = vi.fn((): Answer => ({ ok: true, text: ANSWER, by: 'claude' }))
    const file = sound()
    const m = make({ afconvert: bin('afconvert', AF) }, asked)
    writeFileSync(join(dir, 'afconvert.go'), '')
    m.close()
    expect(() => m.addNotes('live 0\nlive 1')).toThrow(/closed/)
    await expect(m.addFile(file, 'en-US')).rejects.toThrow(/closed/)
    await new Promise((r) => setTimeout(r, 100))
    expect(existsSync(m.store.root)).toBe(false)
    expect(asked).not.toHaveBeenCalled()
  })
  it('goes on with nothing that is there, until it is open again', async () => {
    const asked = vi.fn((): Answer => ({ ok: true, text: ANSWER, by: 'claude' }))
    const m = make({}, asked)
    const x = m.addNotes('live 0\nlive 1')!
    await until(() => m.store.get(x.id)!.minutes)
    m.close()
    m.again(x.id, 'minutes')
    await m.go(x.id)
    m.rename(x.id, 'Other')
    expect(m.remove(x.id)).toBe(false)
    expect(asked).toHaveBeenCalledTimes(1)
    expect(m.store.get(x.id)).toMatchObject({ step: 'ready', title: 'Live test' })
    m.reopen()
    m.again(x.id, 'minutes')
    await until(() => asked.mock.calls.length === 2 && m.store.get(x.id)!.step === 'ready')
    expect(m.remove(x.id)).toBe(true)
  })
  it('a file that was being taken in then is never taken further, and says so if it stays', async () => {
    const asked = vi.fn((): Answer => ({ ok: true, text: ANSWER, by: 'claude' }))
    const file = sound()
    const m = make({ afconvert: bin('afconvert', AF) }, asked)
    const going = m.addFile(file, 'en-US')
    await until(() => m.rows().length === 1)
    m.close()
    writeFileSync(join(dir, 'afconvert.go'), '')
    await expect(going).rejects.toThrow(/closed/)
    expect(asked).not.toHaveBeenCalled()
    m.reopen()
    expect(m.rows()[0]).toMatchObject({ step: 'ready', problem: { fix: 'none' } })
    const again = await m.addFile(file, 'en-US')
    await until(() => m.store.get(again.id)!.minutes)
  })
})

describe('whose agent gets the words', () => {
  const both = (claude: boolean, codex: boolean): Parameters<typeof mayWrite>[2] => [
    { id: 'claude', name: 'Claude', ready: claude },
    { id: 'codex', name: 'Codex', ready: codex }
  ]
  it('is the one the person was told, never the other by itself', () => {
    expect(mayWrite('claude', 'codex', both(true, true))).toBe('claude')
    expect(mayWrite('claude', 'codex', both(false, true))).toBeNull()
    expect(mayWrite(undefined, 'codex', both(false, true))).toBe('codex')
  })
  it('is kept with the meeting, and changes only on the person’s word', async () => {
    const told: unknown[] = []
    const m = make({
      ask: async (_p, _s, _f, who) => (told.push(who), who === 'codex' ? { ok: true, text: ANSWER, by: 'codex', account: 'Work' } : { ok: false, fix: 'agent', why: 'Claude is not signed in' })
    })
    const x = m.addNotes('live 0\nlive 1', 'claude')!
    await until(() => m.store.get(x.id)!.problem)
    m.again(x.id, 'minutes')
    await until(() => told.length === 2 && m.store.get(x.id)!.problem)
    m.again(x.id, 'minutes', 'codex')
    await until(() => m.store.get(x.id)!.minutes)
    expect(told).toEqual(['claude', 'claude', 'codex'])
    expect(m.store.get(x.id)).toMatchObject({ agent: 'codex', by: 'codex', account: 'Work' })
  })
})

/** Asks the installed Codex for its own list; no model is run. Skipped where there is none. */
it('every feature Codex has on by default is one we know', ({ skip }) => {
  let list = ''
  try {
    list = execFileSync('codex', ['features', 'list'], { env: { ...process.env, CODEX_HOME: dir }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 })
  } catch {
    return skip()
  }
  const on = list.split('\n').map((l) => l.trim().split(/\s{2,}/)).filter(([, stage, is]) => is === 'true' && stage !== 'removed').map(([name]) => name)
  expect(on.length).toBeGreaterThan(5)
  expect(on.filter((f) => !(`features.${f}` in CODEX_BARE) && !CODEX_HARMLESS.includes(f))).toEqual([])
})

it('a cut file is mended to a whole number of samples', () => {
  const p = join(dir, 'x.wav')
  writeFileSync(p, Buffer.alloc(44 + 32000))
  truncateSync(p, 44 + 31999)
  expect(mendWav(p)).toBeCloseTo(31998 / 32000, 5)
})
