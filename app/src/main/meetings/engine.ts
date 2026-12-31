import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { basename, extname } from 'node:path'
import {
  clock, LOUD, loudness, MAX_SECONDS, RATE, SOUND_FILES, timeTitle,
  type Line, type Meeting, type MeetingEvent, type MeetingRow, type Minutes, type MinutesAgent, type MinutesItem, type MinutesList, type Problem
} from '../../shared/meetings'
import { closedSoFar, minutesPrompt, readMinutes } from '../../shared/meeting-minutes'
import { holdsSound, levelsOf, MeetingStore, mendWav, readWav, sizeOf, soundThere, WavFile, WordsUnread } from './store'
import { CallSound, LiveSpeech, transcribeFile, type Heard } from './speech'

/**
 * What a meeting goes through: recorded, its words, the minutes. Each step is on disk before the next
 * one starts, so a quit or a crash goes on where it was. No Electron here: what it needs is handed in.
 */
export type Answer = { ok: true; text: string; by: MinutesAgent; account?: string } | { ok: false; fix: Problem['fix']; why: string }
export interface EngineDeps {
  /** native/dictate, or null: the window makes the words (Whisper). */
  speech: string | null
  callSound: string | null
  tell: (e: MeetingEvent) => void
  /** One answer from the person's agent, which has no tools. `told`: whose the person was told it is. */
  ask: (prompt: string, signal: AbortSignal, soFar: (text: string) => void, told?: MinutesAgent) => Promise<Answer>
  /** macOS packs and reads sound files; elsewhere the .wav stays. */
  afconvert?: string
  now?: () => number
}

const newId = (): string => randomBytes(5).toString('hex')
const run = (bin: string, args: string[], signal?: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => execFile(bin, args, { signal, timeout: 20 * 60_000 }, (e) => resolve(!e)))
const UNREAD = 'The transcript is there, but it could not be read. See that its folder may be opened, then try again.'
const PIECE_MAX = 26
const PIECE_MIN = 14

interface Live {
  id: string
  wav: WavFile
  speech: LiveSpeech | null
  deaths: number
  call: CallSound | null
  waiting: Int16Array[]
  waits: number
  /** Loudness of every piece on both sides, to tell which one a line came from. */
  sides: { at: number; here: number; call: number }[]
  callHeard: boolean
  toldCall: number
  over: boolean
}

export class Meetings {
  private live: Live | null = null
  private jobs = new Map<string, { stop: AbortController; done: Promise<void> }>()
  private wantPieces = new Map<string, () => void>()
  /** What went wrong and could not even be written down (a full disk): shown until it is tried again. */
  private stuck = new Map<string, { problem: Problem; cut?: true }>()
  private closed = false
  /** Speech that still finishes what it heard before Stop. */
  private ending = new Set<LiveSpeech>()
  /** Files being taken in: they have no length yet. */
  private adding = new Set<string>()
  /** Shown with a transcript that could not be read; Try again looks once more. */
  private unread = new Set<string>()
  constructor(readonly store: MeetingStore, private d: EngineDeps) {}

  get recording(): string | null {
    return this.live?.id ?? null
  }
  /** Recorded so far. */
  get seconds(): number {
    return this.live?.wav.seconds ?? 0
  }
  private now(): number {
    return (this.d.now ?? Date.now)()
  }
  private changed(id: string, set?: Partial<Meeting>): Meeting | undefined {
    const m = set ? this.store.change(id, set) : this.store.get(id)
    this.d.tell({ t: 'meeting', id })
    return m
  }

  private stick(id: string, text: string, cut?: true): void {
    const step = this.store.get(id)?.step
    this.stuck.set(id, { problem: { fix: step === 'minutes' ? 'minutes' : 'words', text }, ...(cut ? { cut } : {}) })
    this.d.tell({ t: 'meeting', id })
    this.d.tell({ t: 'list' })
  }
  /** As the person sees it. */
  view(id: string): Meeting | undefined {
    const m = this.store.get(id)
    const s = m && this.stuck.get(id)
    const now: Meeting | undefined = s ? { ...m, step: 'ready', problem: s.problem } : m
    if (!now || this.words(id)) return now
    return { ...now, unread: true, ...(now.step === 'ready' ? { problem: { fix: 'words' as const, text: UNREAD } } : {}) }
  }
  /** What was said; null when it cannot be read. */
  words(id: string): Line[] | null {
    try {
      const l = this.store.lines(id)
      this.unread.delete(id)
      return l
    } catch {
      this.unread.add(id)
      return null
    }
  }
  rows(): MeetingRow[] {
    return this.store.rows().map((r) => {
      const s = this.stuck.get(r.id)
      return s ? { ...r, step: 'ready' as const, problem: s.problem } : r
    })
  }
  /** Written out up to here. A line can be on disk a moment before the note that it is. */
  private from(id: string): number {
    return Math.max(this.store.get(id)?.heardTo ?? 0, this.store.lines(id).at(-1)?.to ?? 0)
  }

  /** Whatever makes a folder or gives work asks this first: closed, it may be on its way to the Trash. */
  private open(): void {
    if (this.closed) throw new Error('Meetings is closed.')
  }

  // --- recording ------------------------------------------------------------------------------

  start(o: { lang: string; call: boolean; file?: string; title?: string; agent?: MinutesAgent }): Meeting {
    this.open()
    if (this.live) throw new Error('A meeting is being recorded already.')
    const at = this.now()
    const m = this.store.create({
      title: (o.title ?? o.file?.replace(/\.[^.]+$/, ''))?.trim().slice(0, 90) || timeTitle(at),
      // The name it has in the person's calendar is theirs.
      titleBy: o.title ? 'person' : o.file ? 'file' : 'time',
      startedAt: at, seconds: 0, lang: o.lang, source: o.file ? 'file' : 'recorded', step: 'recording', sound: 'audio.wav', heardTo: 0, levels: [],
      ...(o.agent ? { agent: o.agent } : {})
    })
    let wav: WavFile
    try {
      wav = new WavFile(this.store.path(m.id, 'audio.wav'))
    } catch (e) {
      this.store.remove(m.id)
      throw e
    }
    const live: Live = { id: m.id, wav, speech: null, deaths: 0, call: null, waiting: [], waits: 0, sides: [], callHeard: false, toldCall: 0, over: false }
    this.live = live
    // A file goes in much faster than it is spoken: its words are made afterwards.
    if (!o.file) this.hear(live, m)
    if (o.call && !o.file) this.hearCall(m.id)
    this.d.tell({ t: 'list' })
    return m
  }

  /** The others in the call too, from now on. */
  hearCall(id: string): void {
    const live = this.live
    if (!live || live.id !== id || live.over || live.call || !this.d.callSound) return
    live.call = new CallSound(
      this.d.callSound,
      (pcm) => {
        live.waiting.push(pcm)
        live.waits += pcm.length
        // Never more than a second behind the microphone.
        while (live.waits > RATE && live.waiting.length > 1) live.waits -= live.waiting.shift()!.length
      },
      (why) => {
        live.call = null
        this.d.tell({ t: 'call', id, level: null, why })
      }
    )
  }

  private heard(id: string, live?: Live): Heard {
    return {
      line: (l) => {
        const side = live && this.sideOf(live, l)
        const line: Line = { from: l.from, to: l.to, text: l.text, ...(side ? { side } : {}) }
        const n = this.store.addLine(id, line)
        this.d.tell({ t: 'line', id, n, line })
        this.store.change(id, { heardTo: l.to })
      },
      now: (text) => this.d.tell({ t: 'now', id, text }),
      upTo: (s) => {
        const m = this.store.get(id)
        if (!m || s <= m.heardTo) return
        this.store.change(id, { heardTo: s })
        if (!live) this.d.tell({ t: 'progress', id, step: 'words', part: Math.min(1, s / Math.max(1, m.seconds)) })
      },
      model: (part) => this.d.tell({ t: 'progress', id, step: 'model', part })
    }
  }

  private hear(live: Live, m: Meeting): void {
    if (!this.d.speech) return void this.d.tell({ t: 'listen', id: m.id })
    const from = this.from(m.id)
    live.speech = new LiveSpeech(this.d.speech, m.lang, from, this.heard(m.id, live), (why) => {
      live.speech = null
      console.error('[meetings] speech helper ended while recording:', why)
      // The sound is safe in the file; five times is enough, the rest is written out after Stop.
      if (live.over || ++live.deaths > 5) return
      setTimeout(() => !live.over && this.live === live && this.hear(live, m), 400 * live.deaths)
    })
    // What it missed, from the file.
    const path = this.store.path(m.id, 'audio.wav')
    for (let s = from; s < live.wav.seconds; s += 10) live.speech.feed(readWav(path, s, Math.min(s + 10, live.wav.seconds)))
  }

  /** A piece of the microphone. The call's sound of the same moment is mixed in here. */
  add(id: string, mic: Int16Array): void {
    const live = this.live
    if (!live || live.id !== id || live.over || !mic.length) return
    const here = loudness(mic)
    let pcm = mic
    if (live.call) {
      const other = this.takeCall(live, mic.length)
      const call = loudness(other)
      if (call > LOUD) live.callHeard = true
      live.sides.push({ at: live.wav.seconds, here, call })
      pcm = new Int16Array(mic.length)
      for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, mic[i] + other[i]))
      if (this.now() - live.toldCall > 200) {
        live.toldCall = this.now()
        this.d.tell({ t: 'call', id, level: call })
      }
    }
    try {
      live.wav.add(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength))
    } catch (e) {
      console.error('[meetings] could not write the sound', e)
      this.d.tell({ t: 'ended', id, why: 'The disk is full or cannot be written to, so the recording ended here. Everything up to now is kept.' })
      void this.stop(id)
      return
    }
    live.speech?.feed(Float32Array.from(pcm, (x) => x / 32768))
    if (live.wav.seconds >= MAX_SECONDS) {
      this.d.tell({ t: 'ended', id, why: `The recording ended by itself after ${MAX_SECONDS / 3600} hours.` })
      void this.stop(id)
    }
  }
  private takeCall(live: Live, n: number): Int16Array {
    const out = new Int16Array(n)
    let at = 0
    while (at < n && live.waiting.length) {
      const p = live.waiting[0]
      const take = Math.min(p.length, n - at)
      out.set(p.subarray(0, take), at)
      at += take
      live.waits -= take
      if (take < p.length) live.waiting[0] = p.subarray(take)
      else live.waiting.shift()
    }
    return out
  }
  private sideOf(live: Live, l: { from: number; to: number }): Line['side'] {
    if (!live.callHeard) return undefined
    const over = live.sides.filter((s) => s.at + 0.25 > l.from && s.at < l.to)
    // Told apart up to here: an hour of these is not kept.
    live.sides = live.sides.filter((s) => s.at + 0.25 > l.to - 1)
    if (!over.length) return undefined
    return over.filter((s) => s.call > LOUD).length * 2 >= over.length ? 'call' : 'here'
  }

  /** The person pressed Stop (or the window went away): the words are finished and the minutes written. */
  async stop(id: string, o: { cut?: true } = {}): Promise<void> {
    const live = this.live
    if (!live || live.id !== id || live.over) return
    this.shut(live)
    if (live.wav.seconds < 1) {
      live.speech?.kill()
      this.store.remove(id)
      this.d.tell({ t: 'list' })
      return
    }
    try {
      this.changed(id, { seconds: live.wav.seconds, step: 'words', ...o })
    } catch (e) {
      console.error('[meetings] could not note that the recording ended', e)
      live.speech?.kill()
      this.stick(id, 'The recording ended and is kept, but the disk is full or cannot be written to. Free some space, then try again.', o.cut)
      return
    }
    this.d.tell({ t: 'list' })
    const speech = live.speech
    if (speech) this.ending.add(speech)
    const said = speech ? speech.end().finally(() => this.ending.delete(speech)) : Promise.resolve(false)
    await this.go(id, said)
  }

  /** Nothing hears any more and nothing says it does. Before any saving, which can fail. */
  private shut(live: Live): void {
    live.over = true
    this.live = null
    live.call?.stop()
    try {
      live.wav.close()
    } catch (e) {
      console.error('[meetings] could not close the sound', e)
    }
    this.d.tell({ t: 'over', id: live.id })
  }

  /**
   * Superagent quits, or the app goes to the Trash: what is there is right, and the next start (or `reopen`) goes on
   * with it. Nothing is written into its folder and no words go to an agent after this.
   */
  close(): void {
    this.closed = true
    for (const j of this.jobs.values()) j.stop.abort('quit')
    this.jobs.clear()
    for (const s of this.ending) s.kill()
    this.ending.clear()
    const live = this.live
    if (!live) return
    live.speech?.kill()
    this.shut(live)
  }

  /** It could not go to the Trash: everything works again, and what `close` ended goes on. */
  reopen(): void {
    // Looked at while the folder was away, it may have seemed empty.
    if (this.closed) this.store.forget()
    this.closed = false
    this.resume()
    this.d.tell({ t: 'list' })
  }

  /** On start: what a quit or a crash left half done. */
  resume(): Promise<void>[] {
    return this.store.all().flatMap((m) => this.pickUp(m.id, true) ?? [])
  }
  private pickUp(id: string, cut?: true): Promise<void> | null {
    const m = this.store.get(id)
    if (!m || m.step === 'ready' || this.jobs.has(id) || this.live?.id === id || this.adding.has(id)) return null
    try {
      if (m.source === 'file' && m.step === 'words' && !m.seconds) {
        this.changed(id, { step: 'ready', sound: undefined, problem: { fix: 'none', text: 'This file was not taken in to the end. Use it again.' } })
        return null
      }
      if (m.step === 'recording') {
        const wav = this.store.path(id, 'audio.wav')
        // Only what certainly holds nothing goes. A file that cannot be looked at throws, and stays.
        if (!holdsSound(wav) && !sizeOf(this.store.path(id, 'words.jsonl'))) {
          this.store.remove(id)
          this.d.tell({ t: 'list' })
          return null
        }
        const seconds = mendWav(wav)
        this.store.change(id, { seconds, heardTo: Math.min(seconds, this.from(id)), step: 'words', ...(cut ? { cut } : {}) })
      }
    } catch (e) {
      console.error('[meetings] could not go on with', id, e)
      this.stick(id, 'This recording is kept, but it could not be opened or changed. See that the disk has space and its folder may be written to, then try again.', cut)
      return null
    }
    return this.go(id)
  }

  // --- a file, or notes -----------------------------------------------------------------------

  async addFile(path: string, lang: string, agent?: MinutesAgent): Promise<Meeting> {
    this.open()
    if (!this.d.afconvert) throw new Error('Not here')
    const ext = extname(path).slice(1).toLowerCase()
    if (!SOUND_FILES.includes(ext)) throw new Error(`This is not a sound file Meetings can read. It reads ${SOUND_FILES.slice(0, 8).join(', ')} and the sound of mp4 and mov.`)
    const at = this.now()
    const name = basename(path, extname(path)).slice(0, 90)
    const m = this.store.create({ title: name || timeTitle(at), titleBy: 'file', startedAt: at, seconds: 0, lang, source: 'file', step: 'words', sound: 'audio.wav', heardTo: 0, levels: [], ...(agent ? { agent } : {}) })
    this.d.tell({ t: 'list' })
    const wav = this.store.path(m.id, 'audio.wav')
    let seconds = 0
    this.adding.add(m.id)
    try {
      const ok = await run(this.d.afconvert, ['-f', 'WAVE', '-d', `LEI16@${RATE}`, '-c', '1', path, wav])
      this.open()
      if (!this.store.get(m.id)) return m
      // afconvert puts more in the header than we do: written again as ours, so every reader agrees.
      if (ok) seconds = await this.ours(m.id, wav).catch(() => 0)
      this.open()
    } finally {
      this.adding.delete(m.id)
    }
    if (!seconds || seconds > MAX_SECONDS) {
      this.store.remove(m.id)
      this.d.tell({ t: 'list' })
      throw new Error(seconds ? `This recording is ${clock(seconds)} long. Meetings takes up to ${MAX_SECONDS / 3600} hours.` : 'There is no sound in this file that can be read.')
    }
    this.changed(m.id, { seconds })
    void this.go(m.id)
    return this.store.get(m.id)!
  }
  private async ours(id: string, wav: string): Promise<number> {
    const { open, rename } = await import('node:fs/promises')
    const f = await open(wav, 'r')
    try {
      const head = Buffer.alloc(8)
      let at = 12
      for (;;) {
        const { bytesRead } = await f.read(head, 0, 8, at)
        if (bytesRead < 8) return 0
        if (head.toString('latin1', 0, 4) === 'data') break
        at += 8 + head.readUInt32LE(4) + (head.readUInt32LE(4) & 1)
      }
      at += 8
      if (at === 44) return mendWav(wav)
      const out = new WavFile(this.store.path(id, 'audio.new'))
      const buf = Buffer.alloc(1 << 20)
      for (;;) {
        const { bytesRead } = await f.read(buf, 0, buf.length, at)
        if (!bytesRead) break
        out.add(buf.subarray(0, bytesRead))
        at += bytesRead
      }
      out.close()
      await rename(this.store.path(id, 'audio.new'), wav)
      return out.seconds
    } finally {
      await f.close()
    }
  }

  addNotes(text: string, agent?: MinutesAgent): Meeting | null {
    this.open()
    const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5000)
    if (!lines.length) return null
    const at = this.now()
    const first = lines[0].replace(/^#+\s*/, '')
    const m = this.store.create({ title: first.slice(0, 90), titleBy: 'time', startedAt: at, seconds: 0, lang: '', source: 'notes', step: 'minutes', heardTo: 0, levels: [], ...(agent ? { agent } : {}) })
    for (const t of lines) this.store.addLine(m.id, { from: 0, to: 0, text: t.slice(0, 4000) })
    this.d.tell({ t: 'list' })
    void this.go(m.id)
    return m
  }

  // --- words, then minutes ----------------------------------------------------------------------

  /** Goes on from wherever it stands. One at a time per meeting. */
  go(id: string, live: Promise<boolean> = Promise.resolve(false)): Promise<void> {
    if (this.closed) return Promise.resolve()
    const have = this.jobs.get(id)
    if (have) return have.done
    if (this.stuck.delete(id)) this.d.tell({ t: 'meeting', id })
    const stop = new AbortController()
    const done = this.steps(id, live, stop.signal)
      .catch((e) => {
        console.error('[meetings]', id, e)
        // Deleted, or its folder went away: nobody to tell.
        if (!this.store.get(id) || stop.signal.aborted || !existsSync(this.store.dir(id))) return
        try {
          this.changed(id, { step: 'ready', problem: { fix: this.store.get(id)!.step === 'words' ? 'words' : 'minutes', text: e instanceof WordsUnread ? UNREAD : 'Something went wrong here. The recording is safe.' } })
        } catch {
          this.stick(id, 'The disk is full or cannot be written to. What was recorded is kept. Free some space, then try again.')
        }
      })
      .finally(() => {
        // After a `reopen` another one may be at it.
        if (this.jobs.get(id)?.stop === stop) this.jobs.delete(id)
        this.d.tell({ t: 'list' })
      })
    this.jobs.set(id, { stop, done })
    return done
  }

  private async steps(id: string, live: Promise<boolean>, signal: AbortSignal): Promise<void> {
    let m = this.store.get(id)
    if (m?.step === 'words') {
      const why = (await live) ? null : await this.makeWords(m, signal)
      if (signal.aborted || !this.store.get(id)) return
      if (why) {
        this.changed(id, { step: 'ready', problem: { fix: 'words', text: `The words could not be written out: ${why.replace(/\.$/, '')}. The recording is safe.` } })
        return
      }
      const wav = this.store.path(id, 'audio.wav')
      const cut = m.cut
      const nothing = this.store.lines(id).length === 0
      m = this.changed(id, {
        heardTo: m.seconds,
        ...(existsSync(wav) ? { levels: levelsOf(wav, m.seconds) } : {}),
        step: cut || nothing ? 'ready' : 'minutes',
        problem: nothing
          ? { fix: 'none', text: 'No words were heard. You can still play the recording.' }
          : cut
            ? { fix: 'minutes', text: 'Superagent closed while this was recording. Everything up to then is here.' }
            : undefined
      })
      void this.pack(id).catch((e) => console.error('[meetings] could not pack the sound of', id, e))
    }
    if (m?.step !== 'minutes') return
    this.d.tell({ t: 'progress', id, step: 'minutes' })
    await this.minutes(m, signal)
  }

  private async makeWords(m: Meeting, signal: AbortSignal): Promise<string | null> {
    if (this.d.speech) {
      const path = soundThere(this.store, m)
      if (!path) return 'the sound is gone'
      this.d.tell({ t: 'progress', id: m.id, step: 'words', part: m.heardTo / Math.max(1, m.seconds) })
      return transcribeFile(this.d.speech, path, { from: this.from(m.id), lang: m.lang }, this.heard(m.id), signal)
    }
    // The window makes them, a piece at a time.
    return new Promise((resolve) => {
      const done = (): void => {
        this.wantPieces.delete(m.id)
        resolve(null)
      }
      signal.addEventListener('abort', done, { once: true })
      this.wantPieces.set(m.id, done)
      this.d.tell({ t: 'listen', id: m.id })
      if (this.store.get(m.id)!.heardTo >= m.seconds - 0.3) done()
    })
  }

  /** The next stretch for the window's own speech engine, cut where it is quietest. */
  piece(id: string): { samples: Float32Array; from: number; to: number } | 'wait' | null {
    const m = this.store.get(id)
    if (!m || (m.step !== 'recording' && m.step !== 'words')) return null
    const recording = this.live?.id === id
    const have = recording ? this.live!.wav.seconds : m.seconds
    const from = this.from(id)
    if (recording && have - from < PIECE_MAX) return 'wait'
    if (have - from < 0.3) return null
    const samples = readWav(this.store.path(id, 'audio.wav'), from, Math.min(have, from + PIECE_MAX))
    let cut = samples.length
    if (have - from > PIECE_MAX) {
      const step = RATE / 5
      let low = Infinity
      for (let i = PIECE_MIN * RATE; i + step <= samples.length; i += step) {
        let sum = 0
        for (let j = i; j < i + step; j++) sum += Math.abs(samples[j])
        if (sum <= low) {
          low = sum
          cut = i + step / 2
        }
      }
    }
    return { samples: samples.slice(0, cut), from, to: from + cut / RATE }
  }
  said(id: string, to: number, text: string): void {
    if (this.closed) return
    const m = this.store.get(id)
    if (!m || to <= m.heardTo || (m.step !== 'recording' && m.step !== 'words')) return
    const parts = text.match(/[^.!?。？！]+[.!?。？！]*\s*/gu)?.map((t) => t.trim()).filter(Boolean) ?? []
    const all = parts.reduce((n, t) => n + t.length, 0)
    const from = this.from(id)
    let at = from
    for (const t of parts) {
      // Whisper gives no times for a sentence: its share of the piece is close enough to find it.
      const next = at + ((to - from) * t.length) / all
      const line = { from: at, to: next, text: t }
      this.d.tell({ t: 'line', id, n: this.store.addLine(id, line), line })
      at = next
    }
    this.store.change(id, { heardTo: to })
    if (m.step !== 'words') return
    this.d.tell({ t: 'progress', id, step: 'words', part: Math.min(1, to / m.seconds) })
    if (to >= m.seconds - 0.3) this.wantPieces.get(id)?.()
  }
  /** The window's engine cannot go on. */
  cannotHear(id: string, why: string): void {
    if (this.closed) return
    const j = this.jobs.get(id)
    if (this.store.get(id)?.step !== 'words') return
    j?.stop.abort('words')
    const text = `The words could not be written out: ${why.slice(0, 160)}. The recording is safe.`
    try {
      this.changed(id, { step: 'ready', problem: { fix: 'words', text } })
    } catch {
      this.stick(id, text)
    }
  }

  /** An hour as .wav is 115 MB, packed 15. The .wav goes only once the other one is whole. */
  private async pack(id: string): Promise<void> {
    if (!this.d.afconvert) return
    const wav = this.store.path(id, 'audio.wav')
    const to = this.store.path(id, 'audio.part')
    if (!existsSync(wav)) return
    const ok = await run(this.d.afconvert, ['-f', 'm4af', '-d', 'aac', '-b', '32000', wav, to])
    if (!this.store.get(id)) return
    if (!ok || !existsSync(to)) return void rmSync(to, { force: true })
    const { rename } = await import('node:fs/promises')
    await rename(to, this.store.path(id, 'audio.m4a'))
    this.changed(id, { sound: 'audio.m4a' })
    rmSync(wav, { force: true })
  }

  private async minutes(m: Meeting, signal: AbortSignal): Promise<void> {
    const lines = this.store.lines(m.id)
    let told = 0
    // Each finished point is shown as it comes, checked like the whole.
    const soFar = (text: string): void => {
      if (this.now() - told < 250 || signal.aborted) return
      const closed = closedSoFar(text)
      const got = closed && readMinutes(closed, lines, m.startedAt, newId)
      if (!got) return
      told = this.now()
      this.d.tell({ t: 'part', id: m.id, title: got.title, minutes: got.minutes })
    }
    const again = async (): Promise<Answer> =>
      this.d.ask(minutesPrompt({ startedAt: m.startedAt, lang: m.lang, notes: m.source === 'notes', lines, mark: `=====${randomBytes(8).toString('hex')}=====` }), signal, soFar, this.store.get(m.id)?.agent)
    for (let tries = 0; ; tries++) {
      const a = await again()
      if (signal.aborted || !this.store.get(m.id)) return
      const got = a.ok ? readMinutes(a.text, lines, m.startedAt, newId) : null
      if (a.ok && got) {
        const now = this.store.get(m.id)!
        this.changed(m.id, {
          step: 'ready', problem: undefined, minutes: got.minutes, by: a.by, account: a.account,
          ...(got.title && now.titleBy !== 'person' ? { title: got.title, titleBy: 'minutes' as const } : {})
        })
        return
      }
      // An answer that is no minutes is worth one more try; a refusal is not.
      if (a.ok && tries === 0) continue
      this.changed(m.id, { step: 'ready', problem: a.ok ? { fix: 'minutes', text: 'Your agent’s answer could not be read as minutes.' } : { fix: a.fix, text: a.why } })
      return
    }
  }

  // --- the person's own hand ---------------------------------------------------------------------

  /** `agent`: the person says who may have the words now. */
  again(id: string, step: 'words' | 'minutes', agent?: MinutesAgent): void {
    if (this.closed) return
    const m = this.store.get(id)
    const s = this.stuck.get(id)
    if (m && s && m.step !== 'ready') {
      try {
        if (agent) this.store.change(id, { agent })
      } catch {
        return // Still stuck, and still said.
      }
      void this.pickUp(id, s.cut)
      return
    }
    if (!m || m.step !== 'ready') return
    // Nothing is made anew when the transcript only could not be read: it is looked at once more.
    if (this.unread.has(id) || !this.words(id)) {
      this.words(id)
      this.d.tell({ t: 'meeting', id })
      return
    }
    if (step === 'words') {
      if (!soundThere(this.store, m)) return
    } else if (!this.store.lines(id).length) return
    try {
      this.changed(id, { step, problem: undefined, cut: undefined, ...(agent ? { agent } : {}) })
    } catch {
      return this.stick(id, 'The disk is full or cannot be written to. What was recorded is kept. Free some space, then try again.')
    }
    void this.go(id)
  }
  rename(id: string, title: string): void {
    if (this.closed) return
    const t = title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 90)
    if (t && this.store.get(id)) this.changed(id, { title: t, titleBy: 'person' })
    this.d.tell({ t: 'list' })
  }
  /** Change or remove (null) one point of the minutes. */
  point(id: string, list: MinutesList, item: string, set: Partial<Pick<MinutesItem, 'text' | 'who' | 'due' | 'done' | 'went'>> | null): void {
    if (this.closed) return
    const m = this.store.get(id)
    const have = m?.minutes?.[list]
    if (!m?.minutes || !have) return
    const minutes: Minutes = { ...m.minutes, [list]: have.flatMap((i) => (i.id !== item ? [i] : set === null ? [] : [{ ...i, ...set }])) }
    this.changed(id, { minutes })
    this.d.tell({ t: 'list' })
  }
  /** False: it stays. */
  remove(id: string): boolean {
    if (this.closed || this.live?.id === id) return false
    this.jobs.get(id)?.stop.abort('deleted')
    this.store.remove(id)
    this.stuck.delete(id)
    this.d.tell({ t: 'list' })
    return true
  }
}
