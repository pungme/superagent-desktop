import { describe, it, expect, vi } from 'vitest'

vi.mock('./store', () => ({ getDb: () => ({}) }))
vi.mock('./conductor-store', () => ({
  conductorOfWorker: (_db: unknown, id: string) => (id === 'w' ? {} : null)
}))

import { dropNotice, recordNotice, registerNotifyTool, takeNotice } from './push-intent'

describe('notify_person', () => {
  it('a notice rides on its turn end once, and a new turn drops an unread one', () => {
    expect(recordNotice('c1', 'Build 263 is on TestFlight.', 0)).toBeNull()
    expect(takeNotice('c1')).toBe('Build 263 is on TestFlight.')
    expect(takeNotice('c1')).toBeNull()
    expect(recordNotice('c2', 'Deployed the landing.', 0)).toBeNull()
    dropNotice('c2')
    expect(takeNotice('c2')).toBeNull()
  })

  it('refuses the same news twice and an empty one', () => {
    expect(recordNotice('c3', 'The review of #212 passed.', 0)).toBeNull()
    takeNotice('c3')
    expect(recordNotice('c3', 'The review of #212 passed', 60_000)).toMatch(/already told/)
    expect(takeNotice('c3')).toBeNull()
    expect(recordNotice('c3', '   ', 0)).toMatch(/one short sentence/)
  })

  it('a Conductor worker does not get the tool; any other chat does', () => {
    const names: string[] = []
    const server = { registerTool: (n: string) => names.push(n) } as never
    registerNotifyTool(server, { chatId: 'w' })
    expect(names).toEqual([])
    registerNotifyTool(server, { chatId: 'main' })
    expect(names).toEqual(['notify_person'])
  })
})
