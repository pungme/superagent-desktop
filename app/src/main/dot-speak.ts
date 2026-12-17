import { spawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { EventEmitter } from 'events'
import { kvGet, kvSet } from './store'
import { sayArgs, speakable } from '../shared/speak'

/**
 * The Dot's voice: the Mac's own, through `say`. One voice at a time; a new
 * answer replaces the one being read, and stop() cuts it off at once. The
 * Dot's page pauses the microphone while `speaking` is true (shared/speak.ts).
 */
const MUTE_KEY = 'dot.muted'

export const speech = new EventEmitter()
let child: ChildProcess | null = null

/** The warm voice (native/voice.swift): one process that keeps the Mac's voice loaded. */
let voice: ChildProcess | null = null
let voiceUnavailable = false
let utteranceId = 0
/** The utterance being said through the warm voice; 0 when none. */
let liveId = 0

function voicePath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'voice')]
    : [join(__dirname, '../../native/voice'), join(process.cwd(), 'native/voice')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

function ensureVoice(): ChildProcess | null {
  if (voice && voice.stdin?.writable) return voice
  if (voiceUnavailable || process.platform !== 'darwin' || process.env.COVE_NO_WARM_VOICE === '1') return null
  const bin = voicePath()
  if (!bin) {
    voiceUnavailable = true
    return null
  }
  const p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] })
  voice = p
  let buf = ''
  p.stdout?.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8')
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const raw = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      try {
        const ev = JSON.parse(raw) as { t: string; id?: number }
        if (ev.t === 'end' && ev.id === liveId && liveId !== 0) {
          liveId = 0
          speech.emit('speaking', false)
        }
      } catch {
        /* not a line of ours */
      }
    }
  })
  p.stdin?.on('error', () => {})
  p.on('error', () => {
    voiceUnavailable = true
    voice = null
  })
  p.on('exit', () => {
    if (voice === p) voice = null
    if (liveId !== 0) {
      liveId = 0
      speech.emit('speaking', false)
    }
  })
  return p
}

/** Load the voice ahead of the first answer (the first sound then waits for nothing). */
export function warmVoice(): void {
  if (process.env.COVE_USER_DATA && process.env.COVE_E2E_SAY_LOG) return
  ensureVoice()
}

export function stopVoiceProcess(): void {
  const p = voice
  voice = null
  try {
    p?.kill()
  } catch {
    /* gone */
  }
}

export function isSpeaking(): boolean {
  return !!child || liveId !== 0
}

export function spokenRepliesMuted(): boolean {
  return kvGet(MUTE_KEY) === '1'
}

export function setSpokenRepliesMuted(muted: boolean): void {
  kvSet(MUTE_KEY, muted ? '1' : '0')
  if (muted) stopSpeaking()
  speech.emit('muted', muted)
}

export function stopSpeaking(): boolean {
  if (liveId !== 0) {
    liveId = 0
    try {
      voice?.stdin?.write('{"t":"stop"}\n')
    } catch {
      /* the voice went away */
    }
    speech.emit('speaking', false)
    return true
  }
  const c = child
  if (!c) return false
  child = null
  try {
    c.kill('SIGKILL')
  } catch {
    /* already gone */
  }
  speech.emit('speaking', false)
  return true
}

/** Read an answer aloud. Returns whether anything was said. */
export function speak(markdown: string): boolean {
  if (process.platform !== 'darwin' || spokenRepliesMuted()) return false
  const text = speakable(markdown)
  if (!text) return false
  stopSpeaking()
  // A test run records instead of speaking.
  if (process.env.COVE_USER_DATA && process.env.COVE_E2E_SAY_LOG) {
    void import('fs').then((fs) => fs.appendFileSync(process.env.COVE_E2E_SAY_LOG!, text + '\n'))
    return true
  }
  // The warm voice, when its helper is there: starts in tens of milliseconds.
  const v = ensureVoice()
  if (v?.stdin?.writable) {
    liveId = ++utteranceId
    v.stdin.write(JSON.stringify({ t: 'speak', id: liveId, text }) + '\n')
    speech.emit('speaking', true)
    return true
  }
  const c = spawn('/usr/bin/say', sayArgs(text), { stdio: 'ignore' })
  child = c
  speech.emit('speaking', true)
  const done = (): void => {
    if (child !== c) return
    child = null
    speech.emit('speaking', false)
  }
  c.once('exit', done)
  c.once('error', done)
  return true
}
