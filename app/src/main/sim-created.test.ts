import { beforeEach, expect, it, vi } from 'vitest'

const kv = vi.hoisted(() => new Map<string, string>())
vi.mock('./store', () => ({ kvGet: (k: string) => kv.get(k), kvSet: (k: string, v: string) => void kv.set(k, v) }))
const load = async (): Promise<typeof import('./sim-created')> => {
  vi.resetModules()
  return import('./sim-created')
}
beforeEach(() => kv.clear())

it('an adopted device joins the pool but is never one Superagent made, also after a restart', async () => {
  let m = await load()
  m.noteCreated('aaaa')
  m.noteAdopted('BBBB')
  m = await load()
  expect([...m.createdSims()]).toEqual(['AAAA', 'BBBB'])
  expect([...m.madeSims()]).toEqual(['AAAA'])
  m.forgetCreated(['AAAA'])
  expect([...(await load()).madeSims()]).toEqual([])
})

it('of older records only the two proven devices count, and only while the pool holds them', async () => {
  expect((await load()).madeSims().size).toBe(0)
  const ipad = 'D3ACAEA0-8250-470C-AE50-432B0C6E4EE2'
  kv.set('sim.created', JSON.stringify([ipad, '426F0C68-6FB3-4DB1-A42D-1D79A3CB7D8B', 'OLD']))
  expect([...(await load()).madeSims()]).toEqual([ipad])
})
