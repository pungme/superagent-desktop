import { describe, expect, it } from 'vitest'
import { isHousekeepingEvent } from './housekeeping-event'

describe('old cleanup lines in a Conductor chat', () => {
  it('are the assistant events whose id starts with cleanup-', () => {
    expect(
      isHousekeepingEvent({
        kind: 'assistant',
        id: 'cleanup-1797923045856-ie8s3l',
        text: 'Freed the folder of 1 finished agent. Its chat stays; a new message gives it a fresh folder from main.'
      })
    ).toBe(true)
    expect(isHousekeepingEvent({ kind: 'assistant', id: 'a-1', text: 'Freed the folder' })).toBe(
      false
    )
    expect(isHousekeepingEvent({ kind: 'user', id: 'cleanup-1', text: 'x' })).toBe(false)
    expect(isHousekeepingEvent(null)).toBe(false)
  })
})
