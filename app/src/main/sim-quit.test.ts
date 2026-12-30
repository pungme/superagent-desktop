import { beforeEach, expect, it, vi } from 'vitest'

/** Quitting turns off the simulator left on for the next agent too: nobody owns it any more. */
const WARM = 'AAAAAAAA-0000-0000-0000-000000000001'
const h = vi.hoisted(() => ({ kv: new Map<string, string>(), spawned: [] as string[][] }))
vi.mock('child_process', async (real) => ({
  ...(await real<typeof import('child_process')>()),
  spawn: (_cmd: string, args: string[]) => {
    h.spawned.push(args)
    return { unref: () => undefined }
  }
}))
vi.mock('./store', async (real) => ({
  ...(await real<typeof import('./store')>()),
  kvGet: (k: string) => h.kv.get(k) ?? null,
  kvSet: (k: string, v: string) => void h.kv.set(k, v)
}))
const { shutDownSimulatorsOnQuit } = await import('./simulator')
const { markWarm, warmSimulators } = await import('./sim-warm')

beforeEach(() => {
  h.kv.clear()
  h.spawned = []
  vi.stubEnv('COVE_USER_DATA', '')
})

it.runIf(process.platform === 'darwin')('the warm simulator goes at quit, and is not remembered', () => {
  markWarm(WARM)
  shutDownSimulatorsOnQuit()
  expect(h.spawned).toHaveLength(1)
  expect(h.spawned[0]).toContain(WARM)
  expect(warmSimulators()).toEqual([])
})
it('without one nothing is started', () => {
  shutDownSimulatorsOnQuit()
  expect(h.spawned).toEqual([])
})
