import { describe, it, expect, vi } from 'vitest'

vi.mock('./store', () => ({ getDb: () => ({}) }))
vi.mock('./conductor-store', () => ({
  conductorOfWorker: (_db: unknown, id: string) => (id === 'w' ? {} : null)
}))

import { noteIncognito } from './incognito-ids'
import {
  dropNotice,
  markDelivered,
  recordNotice,
  registerNotifyTool,
  resetNotices,
  takeNotice
} from './push-intent'

describe('notify_person', () => {
  it('a notice rides on its turn end once, and a new turn drops an unread one', () => {
    expect(recordNotice('c1', 'Build 263 is on TestFlight.', 0)).toBeNull()
    expect(takeNotice('c1')).toBe('Build 263 is on TestFlight.')
    expect(takeNotice('c1')).toBeNull()
    expect(recordNotice('c2', 'Deployed the landing.', 0)).toBeNull()
    dropNotice('c2')
    expect(takeNotice('c2')).toBeNull()
  })

  it('refuses news the person already got, and an empty one', () => {
    resetNotices()
    expect(recordNotice('c3', 'The review of #212 passed.', 0)).toBeNull()
    expect(takeNotice('c3')).toBe('The review of #212 passed.')
    markDelivered('c3', 'The review of #212 passed.', 1_000)
    expect(recordNotice('c3', 'The review of #212 passed', 60_000)).toMatch(/already got/)
    expect(takeNotice('c3')).toBeNull()
    expect(recordNotice('c3', '   ', 0)).toMatch(/one short sentence/)
  })

  it('a notice that never went out (dropped, or no phone got it) does not block the same news later', () => {
    resetNotices()
    expect(recordNotice('c4', 'Build 263 is on TestFlight.', 0)).toBeNull()
    dropNotice('c4') // a new message came before the turn ended
    expect(recordNotice('c4', 'Build 263 is on TestFlight.', 1_000)).toBeNull()
    expect(takeNotice('c4')).toBe('Build 263 is on TestFlight.') // taken, but never delivered
    expect(recordNotice('c4', 'Build 263 is on TestFlight.', 2_000)).toBeNull()
  })

  it('the same notice twice in one turn is one', () => {
    resetNotices()
    expect(recordNotice('c5', 'Deployed.', 0)).toBeNull()
    expect(recordNotice('c5', 'Deployed.', 10)).toMatch(/Already noted/)
    expect(takeNotice('c5')).toBe('Deployed.')
  })

  it('a Conductor worker does not get the tool; any other chat does', () => {
    const names: string[] = []
    const server = { registerTool: (n: string) => names.push(n) } as never
    registerNotifyTool(server, { chatId: 'w' })
    expect(names).toEqual([])
    registerNotifyTool(server, { chatId: 'main' })
    expect(names).toEqual(['notify_person'])
  })

  it('an incognito chat does not get it either: no phone hears of one', () => {
    noteIncognito('secret')
    const names: string[] = []
    registerNotifyTool({ registerTool: (n: string) => names.push(n) } as never, { chatId: 'secret' })
    expect(names).toEqual([])
  })
})
