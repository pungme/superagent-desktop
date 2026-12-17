import { spawn, type ChildProcess } from 'child_process'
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

export function isSpeaking(): boolean {
  return !!child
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
  const c = child
  if (!c) return false
  child = null
  try {
    c.kill('SIGTERM')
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
