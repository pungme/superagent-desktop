import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'

process.env.COVE_NO_WARM_VOICE = '1'
vi.mock('electron', () => ({ app: { isPackaged: false } }))

const kv = new Map<string, string>()
vi.mock('./store', () => ({
  kvGet: (k: string) => kv.get(k) ?? null,
  kvSet: (k: string, v: string) => void kv.set(k, v)
}))

const spawned: { args: string[]; proc: EventEmitter & { kill: ReturnType<typeof vi.fn> } }[] = []
vi.mock('child_process', () => ({
  spawn: (_cmd: string, args: string[]) => {
    const proc = Object.assign(new EventEmitter(), { kill: vi.fn() })
    spawned.push({ args, proc })
    return proc
  }
}))

import {
  isSpeaking,
  setSpokenRepliesMuted,
  speak,
  speech,
  spokenRepliesMuted,
  stopSpeaking
} from './dot-speak'

beforeEach(() => {
  stopSpeaking()
  kv.clear()
  spawned.length = 0
})

describe('the Dot speaking', () => {
  it('speaks the cleaned answer, and says when it starts and ends', () => {
    const seen: boolean[] = []
    const on = (v: boolean): number => seen.push(v)
    speech.on('speaking', on)
    expect(speak('Done. **All** fixed, see `a.ts`.')).toBe(true)
    if (process.platform === 'darwin') {
      expect(spawned[0].args).toEqual(['--', 'Done. All fixed, see a.ts.'])
      expect(isSpeaking()).toBe(true)
      spawned[0].proc.emit('exit')
      expect(isSpeaking()).toBe(false)
      expect(seen).toEqual([true, false])
    }
    speech.off('speaking', on)
  })

  it('a stop cuts the voice off at once', () => {
    if (process.platform !== 'darwin') return
    speak('A long answer.')
    expect(stopSpeaking()).toBe(true)
    expect(spawned[0].proc.kill).toHaveBeenCalled()
    expect(isSpeaking()).toBe(false)
    expect(stopSpeaking()).toBe(false)
  })

  it('a new answer replaces the one being read', () => {
    if (process.platform !== 'darwin') return
    speak('First.')
    speak('Second.')
    expect(spawned[0].proc.kill).toHaveBeenCalled()
    expect(spawned).toHaveLength(2)
  })

  it('muting is kept, cuts off, and silences later answers', () => {
    if (process.platform !== 'darwin') return
    speak('Hello there.')
    setSpokenRepliesMuted(true)
    expect(spokenRepliesMuted()).toBe(true)
    expect(isSpeaking()).toBe(false)
    expect(speak('Never heard.')).toBe(false)
    expect(spawned).toHaveLength(1)
    setSpokenRepliesMuted(false)
    expect(speak('Heard again.')).toBe(true)
  })

  it('says nothing for an answer that is only code', () => {
    expect(speak('```js\nlet a = 1\n```')).toBe(false)
  })
})
