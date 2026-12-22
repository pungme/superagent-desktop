import { describe, expect, it, vi, beforeEach } from 'vitest'

const order: string[] = []
const selectChat = vi.fn()
const setActive = vi.fn()
let active: string | null = 'ws-1'
// The tree holds only the active workspace's projects ('ws-1' here, never 'ws-other').
const refresh = vi.fn(async () => undefined)
const refreshChats = vi.fn(async () => undefined)
vi.mock('../state', () => ({
  useStore: {
    getState: () => ({
      warmChat: {},
      activeWorkspaceId: active,
      selectChat,
      setActive,
      refresh,
      refreshChats,
      tree: [{ workspaces: [{ id: 'ws-1' }] }]
    })
  }
}))

import { openConductor, openAgentFull } from './open-conductor'

describe('openConductor', () => {
  const events: { type: string; detail: unknown }[] = []
  beforeEach(() => {
    events.length = 0
    selectChat.mockClear()
    setActive.mockClear()
    refresh.mockClear()
    refreshChats.mockClear()
    order.length = 0
    active = 'ws-1'
    setActive.mockReset()
    refresh.mockReset()
    const w = globalThis as unknown as Record<string, unknown>
    w.window = {
      cove: {
        conductorGet: async () => {
          order.push('read')
          return { chatId: 'main-1' }
        },
        spacesReveal: async (id: string) => {
          order.push(`reveal ${id}`)
          return id === 'ws-other'
        }
      },
      dispatchEvent: (e: { type: string; detail: unknown }) =>
        events.push({ type: e.type, detail: e.detail }),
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

  it('a Conductor of another workspace switches to that workspace first, then opens', async () => {
    refresh.mockImplementation(async () => void order.push('refresh'))
    setActive.mockImplementation((id: string) => void order.push(`active ${id}`))
    await openConductor('ws-other')
    expect(order.filter((o) => o !== 'read').slice(0, 3)).toEqual([
      'reveal ws-other',
      'refresh',
      'active ws-other'
    ])
    expect(refreshChats).toHaveBeenCalled()
    expect(selectChat).toHaveBeenCalledWith('ws-other', 'main-1')
  })

  it('a Conductor already known is drawn before main is asked for its state', async () => {
    // The read blocks main, and the page of the Conductor being left comes down by a message behind it.
    const frames: (() => void)[] = []
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f))
    try {
      const done = openConductor('ws-1')
      await Promise.resolve()
      await Promise.resolve()
      expect(selectChat).toHaveBeenCalledWith('ws-1', 'main-1')
      expect(order).toEqual([])
      frames.shift()!()
      expect(order).toEqual([])
      frames.shift()!()
      await done
      expect(order).toEqual(['read'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('clicked on to another project before it was drawn: nothing more is asked or sent', async () => {
    const done = openConductor('ws-1')
    active = 'ws-2'
    await done
    expect(order).toEqual([])
    expect(events).toEqual([])
  })

  it('an agent of another workspace opens in full after the switch', async () => {
    await openAgentFull('ws-other', 'agent-3')
    expect(refresh).toHaveBeenCalled()
    expect(setActive).toHaveBeenCalledWith('ws-other')
    expect(selectChat).toHaveBeenCalledWith('ws-other', 'agent-3')
  })

  it('a project already on screen costs no switch', async () => {
    await openConductor('ws-1')
    expect(order.filter((o) => o.startsWith('reveal'))).toEqual([])
    expect(refresh).not.toHaveBeenCalled()
  })
})
