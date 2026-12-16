import { describe, expect, it } from 'vitest'
import { remoteUserMessage } from './remote-user'

describe('remoteUserMessage', () => {
  it('carries the recorded id and image count needed by the live thumbnail renderer', () => {
    expect(remoteUserMessage('S-share-1', 'check the padding', 2)).toEqual({
      id: 'S-share-1',
      text: 'check the padding',
      from: 'ios',
      imageCount: 2
    })
  })

  it('marks a Conductor send and leaves the person\'s own message unmarked', () => {
    expect(remoteUserMessage('a', 'brief', 0, undefined, 'conductor').via).toBe('conductor')
    expect('via' in remoteUserMessage('b', 'typed', 0)).toBe(false)
  })
})
