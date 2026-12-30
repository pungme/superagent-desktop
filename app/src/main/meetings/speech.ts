import { spawn, type ChildProcess } from 'node:child_process'
import { frame } from '../../shared/dictation-frames'
import type { Line } from '../../shared/meetings'

/**
 * The words of a meeting, made on this Mac by dictation's helper (native/dictate.swift) in a process
 * of its own, so dictating into a chat works meanwhile. Live: samples in, finished stretches with
 * their times out. A file: read by the helper itself. No Electron here.
 */
export interface Heard {
  line: (l: Line) => void
  /** What is being said now; it may still change. */
  now?: (text: string) => void
  /** Everything up to this second is worked out. */
  upTo?: (s: number) => void
  /** macOS fetches the language, 0-1. */
  model?: (part: number) => void
}
type Said =
  | { t: 'segment'; from: number; to: number; text: string }
  | { t: 'words'; text: string }
  | { t: 'heard'; to: number }
  | { t: 'assets'; progress: number }
  | { t: 'ready' | 'length' }
  | { t: 'final' }
  | { t: 'error' | 'unavailable'; message: string }
  | { t: 'locales'; supported: string[]; installed: string[] }

/** `broke`: what was said could not be taken (the disk is full). Nothing after it is, so no gap is stepped over. */
function eachLine(p: ChildProcess, on: (l: Said) => void, broke?: (e: unknown) => void): void {
  let buf = ''
  let stuck = false
  p.stdout?.setEncoding('utf8')
  p.stdout?.on('data', (c: string) => {
    buf += c
    let nl: number
    while (!stuck && (nl = buf.indexOf('\n')) >= 0) {
      const raw = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      let l: Said
      try {
        l = JSON.parse(raw) as Said
      } catch {
        continue // not a line of ours
      }
      if (!l || typeof l !== 'object') continue
      try {
        on(l)
      } catch (e) {
        stuck = true
        broke?.(e)
      }
    }
  })
}

const UNSAVED = 'the disk is full or cannot be written to'

export class LiveSpeech {
  private p: ChildProcess
  private ended: ((ok: boolean) => void) | null = null
  private over = false
  /** `offset`: the second of the meeting its first sample is from. `died`: it stopped by itself. */
  constructor(bin: string, lang: string, offset: number, h: Heard, died: (why: string) => void) {
    this.p = spawn(bin, ['--locale', lang], { stdio: ['pipe', 'pipe', 'ignore'] })
    let why = 'The speech engine stopped'
    let failed = false
    const fail = (text: string): void => {
      if (!failed) why = text
      failed = true
      this.p.kill()
    }
    const stop = (): void => {
      if (this.over) return
      this.over = true
      if (this.ended) this.ended(false)
      else died(why)
    }
    eachLine(this.p, (l) => {
      // After an error nothing counts, least of all "final".
      if (this.over || failed) return
      if (l.t === 'segment') h.line({ from: offset + l.from, to: offset + l.to, text: l.text })
      else if (l.t === 'words') h.now?.(l.text)
      else if (l.t === 'heard') h.upTo?.(offset + l.to)
      else if (l.t === 'assets') h.model?.(l.progress)
      else if (l.t === 'final') {
        this.over = true
        this.ended?.(true)
        this.p.kill()
      } else if (l.t === 'error' || l.t === 'unavailable') {
        fail(l.message)
      }
    }, (e) => {
      console.error('[meetings] could not save what was said', e)
      fail(UNSAVED)
    })
    this.p.stdin?.on('error', () => {})
    this.p.on('error', stop)
    this.p.on('exit', stop)
    this.write('S', Buffer.from(JSON.stringify({ id: 1, timed: true, locale: lang })))
  }
  private write(kind: 'S' | 'A' | 'E', b?: Uint8Array): void {
    if (this.p.stdin?.writable) this.p.stdin.write(frame(kind, b))
  }
  feed(samples: Float32Array): void {
    this.write('A', new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength))
  }
  /** Everything heard has come out as lines when this says true. */
  end(ms = 20_000): Promise<boolean> {
    if (this.over) return Promise.resolve(false)
    return new Promise((resolve) => {
      const t = setTimeout(() => this.ended?.(false), ms)
      this.ended = (ok) => {
        clearTimeout(t)
        this.ended = null
        this.over = true
        this.p.kill()
        resolve(ok)
      }
      this.write('E')
    })
  }
  kill(): void {
    this.over = true
    this.p.kill()
  }
}

/** A whole file, from a second on. Null when all of it is written out, else why not. */
export function transcribeFile(bin: string, path: string, o: { from: number; lang: string }, h: Heard, signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    const p = spawn(bin, ['--transcribe', path, '--from', String(o.from), '--locale', o.lang], { stdio: ['ignore', 'pipe', 'ignore'] })
    let why: string | null = 'The speech engine stopped'
    let failed = false
    const fail = (text: string): void => {
      if (!failed) why = text
      failed = true
      p.kill()
    }
    const stop = (): void => void p.kill()
    signal?.addEventListener('abort', stop, { once: true })
    eachLine(p, (l) => {
      if (signal?.aborted || failed) return
      if (l.t === 'segment') h.line({ from: l.from, to: l.to, text: l.text })
      else if (l.t === 'heard') h.upTo?.(l.to)
      else if (l.t === 'assets') h.model?.(l.progress)
      else if (l.t === 'final') why = null
      else if (l.t === 'error' || l.t === 'unavailable') fail(l.message)
    }, (e) => {
      console.error('[meetings] could not save what was said', e)
      fail(UNSAVED)
    })
    let told = false
    const end = (): void => {
      if (told) return
      told = true
      signal?.removeEventListener('abort', stop)
      resolve(signal?.aborted ? 'stopped' : why)
    }
    p.on('error', end)
    p.on('close', end)
  })
}

export function speechLangs(bin: string): Promise<{ supported: string[]; installed: string[] } | null> {
  return new Promise((resolve) => {
    const p = spawn(bin, ['--locales'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let got: { supported: string[]; installed: string[] } | null = null
    const t = setTimeout(() => p.kill(), 15_000)
    eachLine(p, (l) => {
      if (l.t === 'locales') got = { supported: l.supported, installed: l.installed }
    })
    const end = (): void => {
      clearTimeout(t)
      resolve(got)
    }
    p.on('error', end)
    p.on('close', end)
  })
}

/** The other side of a call (native/callsound.swift): what the Mac plays, as 16 kHz samples. */
export class CallSound {
  private p: ChildProcess
  private odd: Buffer | null = null
  constructor(bin: string, on: (pcm: Int16Array) => void, failed: (why: string) => void) {
    this.p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    let done = false
    const no = (why: string): void => {
      if (!done) failed(why)
      done = true
    }
    this.p.stdout?.on('data', (c: Buffer) => {
      const b = this.odd ? Buffer.concat([this.odd, c]) : c
      const n = b.length & ~1
      this.odd = n < b.length ? Buffer.from(b.subarray(n)) : null
      const out = new Int16Array(n >> 1)
      for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(i * 2)
      if (out.length) on(out)
    })
    let err = ''
    this.p.stderr?.on('data', (c: Buffer) => {
      err = (err + c.toString('utf8')).slice(-2000)
      const m = /"message":"([^"]*)"/.exec(err)
      if (m) no(m[1])
    })
    this.p.stdin?.on('error', () => {})
    this.p.on('error', () => no('The Mac’s sound could not be started'))
    this.p.on('exit', () => no('The Mac’s sound stopped'))
    this.stop = () => {
      done = true
      this.p.stdin?.end()
      const p = this.p
      setTimeout(() => p.kill(), 1500).unref()
    }
  }
  stop: () => void
}
