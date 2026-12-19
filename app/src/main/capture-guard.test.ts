import { describe, expect, it } from 'vitest'
import { captureInFlight, detachPending, detachWhenCaptured, trackCapture } from './capture-guard'

/** A debugger that records when it was detached relative to the capture. */
function fakeDebugger(log: string[]): { isAttached(): boolean; detach(): void } {
  let on = true
  return {
    isAttached: () => on,
    detach: () => {
      on = false
      log.push('detach')
    }
  }
}

function deferred(): { p: Promise<string>; resolve: (v: string) => void } {
  let resolve!: (v: string) => void
  const p = new Promise<string>((r) => (resolve = r))
  return { p, resolve }
}

describe('detachWhenCaptured', () => {
  it('waits for a clipped capture under way before detaching (the tiny-page bug)', async () => {
    const log: string[] = []
    const cap = deferred()
    const shot = trackCapture(1, () => cap.p.then((v) => (log.push('captured'), v)))
    const dbg = fakeDebugger(log)
    const done = detachWhenCaptured(1, dbg)
    await new Promise((r) => setTimeout(r, 20))
    // The old code detached here, in the middle of the capture.
    expect(log).toEqual([])
    expect(dbg.isAttached()).toBe(true)
    cap.resolve('jpeg')
    await shot
    expect(await done).toBe(true)
    expect(log).toEqual(['captured', 'detach'])
    expect(captureInFlight(1)).toBe(false)
  })

  it('detaches at once when nothing is being captured', async () => {
    const log: string[] = []
    expect(await detachWhenCaptured(2, fakeDebugger(log))).toBe(true)
    expect(log).toEqual(['detach'])
  })

  it('starts no new capture while a detach waits, and allows them again after', async () => {
    const cap = deferred()
    void trackCapture(3, () => cap.p)
    const done = detachWhenCaptured(3, fakeDebugger([]))
    expect(detachPending(3)).toBe(true)
    await expect(trackCapture(3, () => Promise.resolve('x'))).rejects.toThrow(/detaching/)
    cap.resolve('jpeg')
    await done
    expect(detachPending(3)).toBe(false)
    await expect(trackCapture(3, () => Promise.resolve('y'))).resolves.toBe('y')
  })

  it('a capture that fails still counts as finished', async () => {
    const log: string[] = []
    const shot = trackCapture(4, () => Promise.reject(new Error('peek timed out')))
    await shot.catch(() => {})
    expect(await detachWhenCaptured(4, fakeDebugger(log))).toBe(true)
    expect(log).toEqual(['detach'])
  })

  it('gives up after the deadline and says so', async () => {
    const log: string[] = []
    void trackCapture(5, () => new Promise(() => {}))
    expect(await detachWhenCaptured(5, fakeDebugger(log), 40)).toBe(false)
    expect(log).toEqual(['detach'])
  })

  it('leaves other pages alone', async () => {
    const cap = deferred()
    void trackCapture(6, () => cap.p)
    const log: string[] = []
    expect(await detachWhenCaptured(7, fakeDebugger(log))).toBe(true)
    expect(log).toEqual(['detach'])
    expect(captureInFlight(6)).toBe(true)
    cap.resolve('x')
  })
})
