import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** Coming back to the window: loops go on, but never one whose element was hidden meanwhile. */
type Loop = {
  playState: string
  play: ReturnType<typeof vi.fn>
  pause: () => void
  effect: { target: { isConnected: boolean }; getComputedTiming: () => { iterations: number } }
}
const loop = (): Loop => {
  const a: Loop = {
    playState: 'running',
    play: vi.fn(() => void (a.playState = 'running')),
    pause: () => void (a.playState = 'paused'),
    effect: { target: { isConnected: true }, getComputedTiming: () => ({ iterations: Infinity }) }
  }
  return a
}
let loops: Loop[] = []
const heard: Record<string, (e: unknown, v: boolean) => void> = {}

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('document', {
    hidden: false,
    documentElement: { classList: { toggle: () => undefined } },
    addEventListener: () => undefined,
    getAnimations: () => loops
  })
  vi.stubGlobal('window', {
    electron: { ipcRenderer: { on: (c: string, f: never) => void (heard[c] = f) } },
    clearTimeout: () => undefined
  })
  loops = [loop(), loop()]
  ;(await import('./sight')).watchSight()
})
afterEach(() => vi.unstubAllGlobals())

it('a loop goes on when the person comes back', () => {
  heard['app:focus'](null, false)
  expect(loops.map((a) => a.playState)).toEqual(['paused', 'paused'])
  heard['app:focus'](null, true)
  expect(loops.map((a) => a.playState)).toEqual(['running', 'running'])
})
it('one whose project was switched away meanwhile stays ended', () => {
  heard['app:focus'](null, false)
  loops[0].playState = 'idle' // what Chromium does when the element loses its box
  heard['app:focus'](null, true)
  expect(loops[0].play).not.toHaveBeenCalled()
  expect(loops[1].play).toHaveBeenCalledTimes(1)
})
