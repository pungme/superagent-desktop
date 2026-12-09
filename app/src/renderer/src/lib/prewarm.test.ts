import { beforeEach, describe, expect, it, vi } from 'vitest'

const setState = vi.fn()
vi.mock('../state', () => ({
  useStore: { setState: (f: unknown) => setState(f), getState: () => ({}) }
}))

const events: string[] = []
const store = new Map<string, string>()
const conductorGet = vi.fn(async (id: string) => (id === 'none' ? null : { chatId: `main-${id}` }))

beforeEach(() => {
  vi.resetModules()
  setState.mockClear()
  conductorGet.mockClear()
  events.length = 0
  store.clear()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v)
  })
  vi.stubGlobal(
    'CustomEvent',
    class {
      type: string
      detail: unknown
      constructor(t: string, i?: { detail?: unknown }) {
        this.type = t
        this.detail = i?.detail
      }
    }
  )
  vi.stubGlobal('window', {
    cove: { conductorGet },
    dispatchEvent: (e: { type: string; detail: { id: string } }) =>
      events.push(`${e.type}:${e.detail.id}`)
  })
})

describe('warmConductor', () => {
  it('mounts a project’s Conductor once, hidden, naming its Main chat', async () => {
    const { warmConductor } = await import('./prewarm')
    await warmConductor('a')
    await warmConductor('a')
    expect(conductorGet).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['cove:warm-workspace:a'])
    const patch = setState.mock.calls[0][0] as (s: { warmChat: object }) => { warmChat: object }
    expect(patch({ warmChat: {} }).warmChat).toEqual({ a: 'main-a' })
  })

  it('does nothing for a project with no Conductor', async () => {
    const { warmConductor } = await import('./prewarm')
    await warmConductor('none')
    expect(events).toEqual([])
    expect(setState).not.toHaveBeenCalled()
  })

  it('can be turned off', async () => {
    store.set('cove.noPrewarm', '1')
    const { warmConductor } = await import('./prewarm')
    await warmConductor('a')
    expect(conductorGet).not.toHaveBeenCalled()
  })
})
