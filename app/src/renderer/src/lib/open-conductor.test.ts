import { describe, expect, it, vi, beforeEach } from 'vitest'

const selectChat = vi.fn()
const setActive = vi.fn()
vi.mock('../state', () => ({
  useStore: { getState: () => ({ warmChat: {}, selectChat, setActive }) }
}))

import { openConductor } from './open-conductor'

describe('openConductor', () => {
  const events: { type: string; detail: unknown }[] = []
  beforeEach(() => {
    events.length = 0
    selectChat.mockClear()
    const w = globalThis as unknown as Record<string, unknown>
    w.window = {
      cove: { conductorGet: async () => ({ chatId: 'main-1' }) },
      dispatchEvent: (e: { type: string; detail: unknown }) => events.push({ type: e.type, detail: e.detail }),
      addEventListener: () => {},
      removeEventListener: () => {}
    }
    w.CustomEvent = class {
      type: string
      detail: unknown
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type
        this.detail = init?.detail
      }
    }
  })

  it('a click on the Conductor shows Main and sends the list back to the front, never an agent', async () => {
    await openConductor('ws-1')
    expect(selectChat).toHaveBeenCalledWith('ws-1', 'main-1')
    expect(events.map((e) => e.type)).toEqual(['cove:conductor-list', 'cove:conductor-opened'])
    expect(events.some((e) => e.type === 'cove:conductor-inspect')).toBe(false)
  })

  it('an agent rectangle still opens that agent, and does not reset the list', async () => {
    await openConductor('ws-1', 'agent-9')
    expect(events.map((e) => e.type)).toEqual(['cove:conductor-inspect'])
  })
})
