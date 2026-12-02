import { describe, it, expect } from 'vitest'
import { defaultSlots, heavyKind, loadHigh, slotsNow } from './heavy-jobs'

describe('heavyKind', () => {
  it.each([
    ['npm run typecheck', 'typecheck'],
    ['cd app && npx tsc --noEmit -p tsconfig.json', 'typecheck'],
    ['npm run build', 'build'],
    ['npx electron-vite build', 'build'],
    ['npx vitest run', 'test'],
    ['npm test', 'test'],
    ['npx playwright test e2e/smoke.spec.ts', 'e2e'],
    ['PERF=1 npx playwright test e2e/perf', 'e2e'],
    ['npm ci', 'install'],
    ['npm install --no-audit', 'install'],
    ['pnpm i', 'install'],
    ['cd ios && xcodebuild -scheme App -destination "id=X" build', 'xcode'],
    ['cargo test', 'test'],
    ['go build ./...', 'build'],
    ['pnpm build', 'build'],
    ['yarn build', 'build'],
    ['pnpm e2e', 'e2e'],
    ['make', 'build'],
    ['docker build -t x .', 'build'],
    ['npx turbo run build', 'build'],
    ['git pull && npm test', 'test'],
    ['cd app; npm run typecheck', 'typecheck'],
    ['NODE_ENV=test npx vitest run', 'test'],
    ['npx vitest run src/a.test.ts && npx vitest run', 'test'],
    ['(cd app && npm ci)', 'install'],
    ['time npm run build', 'build'],
    ['swift build', 'xcode'],
    ['cd Packages/Core && swift test --parallel', 'xcode'],
    ['xcrun swift test', 'xcode'],
    ['xcrun --sdk macosx swift build -c release', 'xcode'],
    ['/usr/bin/xcrun -sdk iphonesimulator xcodebuild -scheme App build', 'xcode'],
    ['/usr/bin/swift run supercut', 'xcode'],
    ['swift package plugin --allow-writing-to-package-directory format', 'xcode'],
    ['swift-test --filter X', 'xcode']
  ])('%s → %s', (cmd, kind) => {
    expect(heavyKind(cmd)).toBe(kind)
  })

  it.each([
    'git status',
    'ls -la node_modules',
    'grep -rn tsc src',
    'npx vitest run src/shared/heavy-jobs.test.ts',
    'npx vitest run --reporter=dot src/main/a.test.ts src/main/b.test.ts',
    'pytest tests/test_api.py',
    'xcodebuild -list',
    'npm install -g pnpm',
    'cat package.json',
    'node --version',
    'git commit -m "npm test fix"',
    'gh pr create --body "run npm test"',
    'echo "run npm run build"',
    'git log --grep="npm i"',
    'cat log | grep "playwright test"',
    "cat > notes.md <<'EOF'\nrun npm run build then npx playwright test\nEOF",
    'yarn --version',
    'make -n',
    'npm run lint',
    'swift package resolve',
    'swift package describe',
    'swift --version',
    'xcrun -f swift',
    'xcrun --show-sdk-path',
    'xcrun simctl list devices'
  ])('%s is not heavy', (cmd) => {
    expect(heavyKind(cmd)).toBeNull()
  })
})

describe('slots', () => {
  it('the busy limit is about cores / 9, one on a small Mac', () => {
    expect(defaultSlots(4)).toBe(1)
    expect(defaultSlots(8)).toBe(1)
    expect(defaultSlots(18)).toBe(2)
    expect(defaultSlots(24)).toBe(3)
    expect(defaultSlots(64)).toBe(7)
  })
  it('busy from load ≥ 2.5 × cores; the limit applies while busy, 1 when overloaded (≥ 4 ×)', () => {
    expect(loadHigh(44, 18)).toBe(false)
    expect(loadHigh(45, 18)).toBe(true)
    expect(slotsNow({ cores: 18, load1: 50 })).toBe(2)
    expect(slotsNow({ cores: 18, load1: 89 })).toBe(1) // the meltdown of 2026-11-29
    expect(slotsNow({ cores: 18, load1: 50, setting: 3 })).toBe(3)
    expect(slotsNow({ cores: 18, load1: 238, setting: 3 })).toBe(1)
  })
})

describe('e2e runs that open windows', () => {
  it.each([
    'npx playwright test --headed',
    'COVE_E2E_QUIET=0 npx playwright test e2e/smoke.spec.ts',
    'npx playwright test --ui',
    'PWDEBUG=1 npx playwright test',
    'npx cypress open'
  ])('%s opens windows', async (cmd) => {
    const { opensWindow } = await import('./heavy-jobs')
    expect(heavyKind(cmd)).toBe('e2e')
    expect(opensWindow(cmd)).toBe(true)
  })
  it.each(['npx playwright test', 'npx playwright test e2e/conductor-load.spec.ts', 'npx cypress run'])(
    '%s is headless',
    async (cmd) => {
      const { opensWindow } = await import('./heavy-jobs')
      expect(opensWindow(cmd)).toBe(false)
    }
  )
})

describe('slotWaitingLine', () => {
  it('says what waits and how many are ahead', async () => {
    const { slotWaitingLine } = await import('./heavy-jobs')
    expect(slotWaitingLine('tests', 0)).toBe('Waiting for a build slot (tests)')
    expect(slotWaitingLine('build', 2)).toBe('Waiting for a build slot (build, 2 ahead)')
  })
})

describe('the two switches', () => {
  it('defaults: hold back on; no limit unless busy, then the slots for this Mac', async () => {
    const { governorNow, parseGovernor, DEFAULT_GOVERNOR } = await import('./heavy-jobs')
    expect(parseGovernor(undefined)).toEqual(DEFAULT_GOVERNOR)
    expect(parseGovernor({ slots: 7, holdBack: 'x' })).toEqual(DEFAULT_GOVERNOR)
    expect(parseGovernor({ slots: 8, holdBack: false })).toEqual({ slots: 8, holdBack: false, maxAgents: 12 })
    // "Most agents working at once" survives the store round trip a restart makes, clamped to 2..30
    const saved = JSON.stringify({ holdBack: true, slots: 'auto', maxAgents: 20 })
    expect(parseGovernor(JSON.parse(saved)).maxAgents).toBe(20)
    expect(parseGovernor(JSON.parse(JSON.stringify(parseGovernor({ maxAgents: 'none' })))).maxAgents).toBe('none')
    expect(parseGovernor({ maxAgents: 500 }).maxAgents).toBe(30)
    expect(parseGovernor({ maxAgents: 0 }).maxAgents).toBe(2)
    expect(DEFAULT_GOVERNOR.maxAgents).toBe(12)
    expect(governorNow(DEFAULT_GOVERNOR, 18, 4)).toEqual({ slots: Infinity, holdBack: false })
    expect(governorNow(DEFAULT_GOVERNOR, 18, 40)).toEqual({ slots: Infinity, holdBack: false })
    expect(governorNow(DEFAULT_GOVERNOR, 18, 50)).toEqual({ slots: 2, holdBack: true })
    expect(governorNow(DEFAULT_GOVERNOR, 18, 238)).toEqual({ slots: 1, holdBack: true })
    // The latch says busy on the way down from a peak.
    expect(governorNow(DEFAULT_GOVERNOR, 18, 35, true)).toEqual({ slots: 2, holdBack: true })
  })
  it('hold back off: no limit, nothing delayed, whatever the load', async () => {
    const { governorNow } = await import('./heavy-jobs')
    expect(governorNow({ holdBack: false, slots: 'auto', maxAgents: 12 }, 18, 238)).toEqual({
      slots: Infinity,
      holdBack: false
    })
  })
  it('no limit: nothing queues, whatever the load; a number applies while busy', async () => {
    const { governorNow } = await import('./heavy-jobs')
    expect(governorNow({ holdBack: true, slots: 'none', maxAgents: 12 }, 18, 238).slots).toBe(Infinity)
    expect(governorNow({ holdBack: true, slots: 3, maxAgents: 12 }, 18, 4).slots).toBe(Infinity)
    expect(governorNow({ holdBack: true, slots: 3, maxAgents: 12 }, 18, 50).slots).toBe(3)
  })
})
