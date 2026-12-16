import { describe, expect, it } from 'vitest'
import { remoteUserMessage } from './remote-user'

describe('remoteUserMessage', () => {
  it('marks a Conductor send, and leaves the person\'s own message unmarked', () => {
    expect(remoteUserMessage('a', 'brief', 0, undefined, 'conductor').via).toBe('conductor')
    expect('via' in remoteUserMessage('b', 'typed', 0)).toBe(false)
  })
})
