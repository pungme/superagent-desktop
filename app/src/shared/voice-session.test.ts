import { describe, expect, it } from 'vitest'
import {
  PAUSE_MS,
  decide,
  finalAction,
  isStopCommand,
  onPartial,
  startVoice
} from './voice-session'

describe('isStopCommand', () => {
  it('takes a short, whole stop', () => {
    for (const s of ['stop', 'Stop.', 'wait', 'stop it', 'please stop now', 'hold on', 'Cancel!'])
      expect(isStopCommand(s), s).toBe(true)
  })
  it('never takes an instruction that merely contains the word', () => {
    for (const s of [
      "don't stop the music",
      'wait for the page to load and click save',
      'open notes and write stop',
      'stop the build in the terminal and restart',
      'hello',
      ''
    ])
      expect(isStopCommand(s), s).toBe(false)
  })
})

describe('decide', () => {
  it('sends a sentence only after the pause', () => {
    let s = startVoice(0)
    s = onPartial(s, 'open notes', 100)
    expect(decide(s, 100 + PAUSE_MS - 1)).toEqual({ kind: 'none' })
    s = onPartial(s, 'open notes and write hello', 500)
    expect(decide(s, 500 + PAUSE_MS - 1)).toEqual({ kind: 'none' })
    expect(decide(s, 500 + PAUSE_MS)).toEqual({ kind: 'send', text: 'open notes and write hello' })
  })
  it('an unchanged partial does not restart the pause clock', () => {
    let s = onPartial(startVoice(0), 'hi', 100)
    s = onPartial(s, 'hi', 600)
    expect(decide(s, 100 + PAUSE_MS)).toEqual({ kind: 'send', text: 'hi' })
  })
  it('stops at once, without waiting for the pause', () => {
    const s = onPartial(startVoice(0), 'stop', 10)
    expect(decide(s, 11)).toEqual({ kind: 'stop' })
  })
  it('does nothing while silent', () => {
    expect(decide(startVoice(0), 99999)).toEqual({ kind: 'none' })
  })
})

describe('finalAction', () => {
  it('routes a lone stop word to stop and anything else to send', () => {
    expect(finalAction('Stop.')).toEqual({ kind: 'stop' })
    expect(finalAction('  ')).toEqual({ kind: 'none' })
    expect(finalAction('open notes')).toEqual({ kind: 'send', text: 'open notes' })
  })
})
