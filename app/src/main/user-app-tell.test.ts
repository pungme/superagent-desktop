import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { teller } from './user-app-tell'

let told: boolean[]
let keys: boolean
let alive: boolean
let reloads: number
let sees: () => Promise<boolean>
const make = (): ReturnType<typeof teller> =>
  teller({ alive: () => alive, keys: () => keys, tell: (k) => (told.push(k), sees()), reload: () => reloads++ })
beforeEach(() => {
  vi.useFakeTimers()
  told = []
  keys = false
  alive = true
  reloads = 0
  sees = async () => true
})
afterEach(() => vi.useRealTimers())

it('with the person in the chat, the page hears at once that it does not have the keyboard', async () => {
  make().changed()
  await vi.advanceTimersByTimeAsync(5000)
  expect([told, reloads]).toEqual([[false], 0])
})
it('typing in the app: told so, and once more when the keyboard goes to the chat', async () => {
  keys = true
  make().changed()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(told).toEqual([true])
  keys = false
  await vi.advanceTimersByTimeAsync(600)
  expect(told).toEqual([true, false])
  await vi.advanceTimersByTimeAsync(20_000)
  expect([told, reloads]).toEqual([[true, false], 0])
})
it('a page that does not see to it, or hangs, is reloaded, once', async () => {
  sees = async () => false
  make().changed()
  await vi.advanceTimersByTimeAsync(3000)
  expect(reloads).toBe(1)
  sees = () => new Promise(() => undefined)
  make().changed()
  await vi.advanceTimersByTimeAsync(3000)
  expect(reloads).toBe(2)
})
it('many changes are one, and a closed app hears nothing', async () => {
  keys = true
  const t = make()
  for (let i = 0; i < 9; i++) t.changed()
  await vi.advanceTimersByTimeAsync(300)
  expect(told).toEqual([true])
  t.stop()
  keys = false
  await vi.advanceTimersByTimeAsync(5000)
  expect(told).toEqual([true])
  t.changed()
  alive = false
  await vi.advanceTimersByTimeAsync(5000)
  expect([told, reloads]).toEqual([[true], 0])
})
