import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
const fake = vi.hoisted(() => ({ quit: vi.fn(), on: vi.fn() }))
vi.mock('electron', () => ({ app: fake }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
})
describe('quit drain', () => {
  it('starts only on will-quit, joins repeated quits and resumes after draining', async () => {
    const events = new EventEmitter()
    fake.on.mockImplementation((name, cb) => events.on(name, cb))
    const { registerQuitDrain } = await import('./quit-drain')
    let finish!: () => void
    const task = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )
    registerQuitDrain(task)
    events.emit('before-quit', { preventDefault: vi.fn() })
    expect(task).not.toHaveBeenCalled()
    const preventDefault = vi.fn()
    events.emit('will-quit', { preventDefault })
    events.emit('will-quit', { preventDefault })
    expect(task).toHaveBeenCalledTimes(1)
    expect(preventDefault).toHaveBeenCalledTimes(2)
    expect(fake.quit).not.toHaveBeenCalled()
    finish()
    // Not in the event's own microtasks: Electron ignores a quit() made there.
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(fake.quit).not.toHaveBeenCalled()
    await new Promise(setImmediate)
    await new Promise(setImmediate)
    expect(fake.quit).toHaveBeenCalledTimes(1)
    events.emit('will-quit', { preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(2)
  })
  it('the explicit updater drain completes before its forced exit can be armed', async () => {
    const events = new EventEmitter()
    fake.on.mockImplementation((name, cb) => events.on(name, cb))
    const { registerQuitDrain, drainBeforeQuit } = await import('./quit-drain')
    const task = vi.fn(async () => {})
    registerQuitDrain(task)
    await drainBeforeQuit()
    const preventDefault = vi.fn()
    events.emit('will-quit', { preventDefault })
    await drainBeforeQuit()
    expect(preventDefault).not.toHaveBeenCalled()
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('waits for what else must happen before the app is gone, also when one of them fails', async () => {
    const events = new EventEmitter()
    fake.on.mockImplementation((name, cb) => events.on(name, cb))
    const { registerQuitDrain, drainBeforeQuit, alsoBeforeQuit } = await import('./quit-drain')
    const order: string[] = []
    registerQuitDrain(async () => void order.push('terminals'))
    alsoBeforeQuit(async () => {
      order.push('fails')
      throw new Error('no')
    })
    alsoBeforeQuit(async () => void order.push('incognito'))
    await drainBeforeQuit()
    expect(order).toEqual(['terminals', 'fails', 'incognito'])
  })
})
