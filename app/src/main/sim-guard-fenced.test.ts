import { afterEach, expect, it, vi } from 'vitest'
import { SimAppCleanup } from './sim-app-cleanup-core'
import { setSimAppActivity } from './sim-app-activity'

const touched = vi.hoisted(() => vi.fn())
/** What an agent's shell may still run on a device whose last removal was not confirmed. */
const U = '00000000-0000-4000-8000-00000000FA4E' // made up: no such device
vi.mock('./store', () => ({ getChat: () => null }))
vi.mock('./sim-handoff', () => ({ simulatorWentOn: async () => null }))
vi.mock('./simulator', () => ({
  chatHoldingSimulator: () => null,
  noteSimulatorUsed: () => undefined,
  touchSimulator: touched,
  simulatorsByChat: () => new Map([['mine', '00000000-0000-4000-8000-00000000FA4E']]),
  knownDeviceNames: () => new Map()
}))
const { simulatorBeforeShell } = await import('./sim-guard')
const run = async (command: string): Promise<string> => {
  const r = await simulatorBeforeShell('Bash', { command }, 'mine')
  return !r ? 'passes' : r.includes('said once') ? 'refused once' : 'refused'
}
const fence = (): void =>
  setSimAppActivity(new SimAppCleanup({ now: Date.now, unused: async () => true, unclaimed: () => true, simctl: async () => '{}', log: () => undefined }, [U]))
afterEach(async () => {
  setSimAppActivity(undefined) // restarted: what was said is forgotten
  await run(`ls ${U}`)
})

it.each(['npx expo run:ios', 'flutter run', 'npm run ios', './ios-run.sh', 'make test-ios', 'yarn detox test', `shasum ${U}.zip`])(
  'a script that does not say what it does is told once: %s', async (c) => {
    fence()
    expect(await run(c)).toBe('refused once')
    expect(await run(c)).toBe('passes')
  }
)
it.each(['timeout -s KILL 600 xcodebuild test -scheme A', 'nice xcodebuild test -scheme A', `OUT="$(xcodebuild test -scheme A -destination id=${U})"`])(
  'refused every time: %s', async (c) => {
    fence()
    expect(await run(c)).toBe('refused')
    expect(await run(c)).toBe('refused')
  }
)
it('a harmless script does not use up the warning of another one', async () => {
  fence()
  expect(await run('bash scripts/lint.sh')).toBe('refused once')
  expect(await run('./ios-run.sh')).toBe('refused once')
  expect(await run('npx vitest run src/shared/sim-line.test.ts')).toBe('passes')
})
it('only what uses the simulator keeps hold of it', async () => {
  for (const c of ['npx expo export --platform web', 'flutter test', 'npx expo install expo-camera', 'npm install detox']) {
    touched.mockClear()
    expect(await run(c)).toBe('passes')
    expect(touched, c).not.toHaveBeenCalled()
  }
  for (const c of ['npx expo run:ios', 'npx react-native run-ios', 'flutter run', 'yarn detox test', 'npm run ios']) {
    touched.mockClear()
    await run(c)
    expect(touched, c).toHaveBeenCalled()
  }
})
