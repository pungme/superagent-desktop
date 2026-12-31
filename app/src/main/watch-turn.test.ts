import { beforeEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ kv: new Map<string, string>(), mains: { worker: 'main' } as Record<string, string> }))
vi.mock('./store', () => ({ getDb: () => ({}), kvGet: (k: string) => h.kv.get(k) ?? null, kvSet: (k: string, v: string) => void h.kv.set(k, v) }))
vi.mock('./conductor-store', () => ({ conductorOfWorker: (_: unknown, id: string) => (h.mains[id] ? { chatId: h.mains[id] } : null) }))
import { forgetWatchTurnsForTests, isWatchTurn, noteSend, orderFromMain } from './watch-turn'
const watch = { watch: true }
const person = { person: true }
beforeEach(() => { h.kv.clear(); forgetWatchTurnsForTests(); vi.useFakeTimers({ now: 1000 }) })

it('lasts until the person writes there, not until a notice does, and survives a restart', () => {
  noteSend('main', watch)
  noteSend('main', {})
  expect(isWatchTurn('main')).toBe(true)
  forgetWatchTurnsForTests()
  expect(isWatchTurn('main')).toBe(true)
  noteSend('main', { ...person, running: true })
  expect(isWatchTurn('main')).toBe(true) // the turn the Watch started still runs
  noteSend('main', person)
  expect(isWatchTurn('main')).toBe(false)
  expect(isWatchTurn(null)).toBe(false)
})
it('goes along with a brief of the Conductor, also one that is held until later', () => {
  noteSend('main', watch)
  noteSend('worker', { conductor: true })
  expect(isWatchTurn('worker')).toBe(true)
  noteSend('worker', person)
  orderFromMain('main', 'worker')
  noteSend('main', person)
  noteSend('worker', { conductor: true })
  expect(isWatchTurn('worker')).toBe(true)
})
it("the Conductor lifts it only with the person's newer words behind it", () => {
  noteSend('worker', watch)
  noteSend('worker', { conductor: true })
  expect(isWatchTurn('worker')).toBe(true)
  vi.setSystemTime(2000)
  noteSend('main', person)
  noteSend('worker', { conductor: true })
  expect(isWatchTurn('worker')).toBe(false)
})
