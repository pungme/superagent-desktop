import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('fs', async (orig) => ({ ...(await orig<typeof import('fs')>()), existsSync: () => true }))
vi.mock('./store', () => ({ kvGet: () => null, kvSet: () => {} }))

const writes: string[] = []
let proc: EventEmitter & { stdout: EventEmitter; stdin: object; kill: () => void }
vi.mock('child_process', () => ({
  spawn: () => {
    proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), { writable: true, write: (s: string) => void writes.push(s) }),
      kill: () => {}
    })
    return proc
  }
}))

import { isSpeaking, speak, speech, stopSpeaking } from './dot-speak'

const line = (o: object): void => void proc.stdout.emit('data', Buffer.from(JSON.stringify(o) + '\n'))

describe('the warm voice', () => {
  it('is asked to speak, is speaking until its end, and a stop cuts it at once', () => {
    const seen: boolean[] = []
    speech.on('speaking', (s: boolean) => seen.push(s))
    expect(speak('Two meetings tomorrow.')).toBe(true)
    const sent = JSON.parse(writes[0])
    expect(sent).toMatchObject({ t: 'speak', text: 'Two meetings tomorrow.' })
    expect(isSpeaking()).toBe(true)
    line({ t: 'end', id: sent.id })
    expect(isSpeaking()).toBe(false)

    speak('Another answer.')
    expect(isSpeaking()).toBe(true)
    stopSpeaking()
    expect(isSpeaking()).toBe(false)
    expect(writes.some((w) => w.includes('"stop"'))).toBe(true)
  })

  it('an end from a cut-off earlier answer does not stop the one that replaced it', () => {
    speak('First answer here.')
    const first = JSON.parse(writes[writes.length - 1]).id
    speak('Second answer here.')
    line({ t: 'end', id: first })
    expect(isSpeaking()).toBe(true)
    line({ t: 'end', id: JSON.parse(writes[writes.length - 1]).id })
    expect(isSpeaking()).toBe(false)
  })
})
