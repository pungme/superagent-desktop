import { appendFileSync } from 'node:fs'
import { Session } from 'node:inspector'
import { workerData } from 'node:worker_threads'
import { LOOK_MS, StallTracker, type Frame, type StallWatchData } from './stall-watch'

/** Watches main's heartbeat from outside and, while it is stuck, asks V8 what main is running. */
const { beat, logPath, stallMs } = workerData as StallWatchData
const cell = new Int32Array(beat)

const write = (line: string): void => {
  try {
    appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`)
  } catch {
    /* a log must never break the app */
  }
}

let looking = false
function look(done: (frames: Frame[]) => void): void {
  if (looking) return
  looking = true
  const s = new Session()
  const files = new Map<string, string>()
  const end = (): void => {
    // Closing the session also lets main go on, whatever state it was in.
    try {
      s.disconnect()
    } catch {
      /* already closed */
    }
    looking = false
  }
  try {
    s.connectToMainThread()
    s.on('Debugger.scriptParsed', (m) => files.set(m.params.scriptId, m.params.url))
    s.once('Debugger.paused', (m) => {
      const frames = m.params.callFrames.map((f) => ({
        fn: f.functionName,
        file: (f.url || files.get(f.location.scriptId) || '').split('/').pop() ?? '',
        line: f.location.lineNumber + 1
      }))
      end()
      done(frames)
    })
    s.post('Debugger.enable')
    s.post('Debugger.pause')
    // Main came back (or sits in one long system call): never leave a pause waiting for the next click.
    setTimeout(() => looking && end(), LOOK_MS * 4).unref()
  } catch {
    end()
  }
}

const tracker = new StallTracker(stallMs, Date.now())
setInterval(() => {
  const step = tracker.tick(Atomics.load(cell, 0), Date.now())
  if (step.line) write(step.line)
  if (step.look) look((frames) => tracker.add(frames))
}, Math.min(LOOK_MS, stallMs / 5))
