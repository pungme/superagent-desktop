import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * What the windows are told about the key listener: Settings shows whether it is there, and the
 * menu-bar tile says "Using your Mac". Both went on saying what was no longer true.
 */
const sent = vi.hoisted(() => [] as [string, unknown][])
const watch = vi.hoisted(() => ({
  opts: null as null | {
    onVerdict: (v: 'halt' | 'stop') => void
    onLost?: (restarted: boolean) => void
    onReady?: () => void
  }
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, on: vi.fn(), getVersion: () => '2.1.23-beta.1' },
  clipboard: {},
  desktopCapturer: {},
  globalShortcut: { register: vi.fn(() => true), unregister: vi.fn() },
  ipcMain: { handle: vi.fn() },
  screen: {},
  shell: {},
  systemPreferences: {}
}))
vi.mock('./store', () => ({ getChat: () => undefined, kvGet: () => undefined, kvSet: vi.fn() }))
vi.mock('./util', () => ({
  broadcastToWindows: (c: string, p?: unknown) => void sent.push([c, p])
}))
vi.mock('./keywatch', () => ({
  startKeyWatch: (o: typeof watch.opts) => void (watch.opts = o),
  stopKeyWatch: vi.fn(),
  keyWatchState: () => 'on'
}))

process.env.COVE_E2E_KEYWATCH = '1'
const { holdStopKeyFor, tookOver } = await import('./computer-use')

describe('the key listener, as the windows hear it', () => {
  beforeEach(() => {
    holdStopKeyFor('test')
    sent.length = 0
  })

  it('has Settings look again when it is lost, and when it is back', () => {
    watch.opts!.onLost!(true)
    expect(sent).toEqual([['computer:changed', undefined]])
    watch.opts!.onReady!()
    expect(sent).toHaveLength(2)
    expect(sent[1][0]).toBe('computer:changed')
  })

  it('a person taking over ends "Using your Mac" at once', () => {
    watch.opts!.onVerdict('halt')
    expect(tookOver()).toBe(true)
    expect(sent).toEqual([['computer:active', false]])
  })
})
