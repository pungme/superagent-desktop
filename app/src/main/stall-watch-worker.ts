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

/** Ends the look that is open, if any. Closing its session takes the pause back, and lets a paused main go. */
let endLook: (() => void) | null = null

function look(done: (frames: Frame[], waitedMs: number) => void): void {
  if (endLook) return
  const asked = Date.now()
  const s = new Session()
  const files = new Map<string, string>()
  const end = (): void => {
    if (endLook === end) endLook = null
    try {
      s.disconnect()
    } catch {
      /* already closed */
    }
  }
  endLook = end
  try {
    s.connectToMainThread()
    s.on('Debugger.scriptParsed', (m) => files.set(m.params.scriptId, m.params.url))
    s.once('Debugger.paused', (m) => {
      const waited = Date.now() - asked
      let frames: Frame[] = []
      try {
        frames = m.params.callFrames.map((f) => ({
          fn: f.functionName,
          file: (f.url || files.get(f.location.scriptId) || '').split('/').pop() ?? '',
          line: f.location.lineNumber + 1
        }))
      } finally {
        end()
      }
      done(frames, waited)
    })
    s.post('Debugger.enable')
    // Stays asked for until main answers: a long native call is named the moment it returns. Main beating
    // again without an answer takes it back (below), so no pause waits for the next click.
    s.post('Debugger.pause')
  } catch {
    end()
  }
}

const tracker = new StallTracker(stallMs, Date.now())
let seen = 0
setInterval(
  () => {
    const now = Atomics.load(cell, 0)
    if (now !== seen) endLook?.()
    seen = now
    const step = tracker.tick(now, Date.now())
    if (step.line) write(step.line)
    if (step.look) look((frames, waited) => tracker.add(frames, waited))
  },
  Math.min(LOOK_MS, stallMs / 5)
)
