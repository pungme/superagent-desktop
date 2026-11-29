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
    ['time npm run build', 'build']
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
    'npm run lint'
  ])('%s is not heavy', (cmd) => {
    expect(heavyKind(cmd)).toBeNull()
  })
})

describe('slots', () => {
  it('two by default, one on a small Mac, more on a big one', () => {
    expect(defaultSlots(4)).toBe(1)
    expect(defaultSlots(8)).toBe(2)
    expect(defaultSlots(18)).toBe(2)
    expect(defaultSlots(24)).toBe(3)
    expect(defaultSlots(64)).toBe(4)
  })
  it('one while the Mac is loaded (load over cores × 1.5)', () => {
    expect(loadHigh(27, 18)).toBe(false)
    expect(loadHigh(28, 18)).toBe(true)
    expect(slotsNow({ cores: 18, load1: 4 })).toBe(2)
    expect(slotsNow({ cores: 18, load1: 238 })).toBe(1)
    expect(slotsNow({ cores: 18, load1: 4, setting: 3 })).toBe(3)
    expect(slotsNow({ cores: 18, load1: 238, setting: 3 })).toBe(1)
  })
})

describe('slotWaitingLine', () => {
  it('says what waits and how many are ahead', async () => {
    const { slotWaitingLine } = await import('./heavy-jobs')
    expect(slotWaitingLine('tests', 0)).toBe('Waiting for a build slot (tests)')
    expect(slotWaitingLine('build', 2)).toBe('Waiting for a build slot (build, 2 ahead)')
  })
})

describe('the two switches', () => {
  it('defaults: hold back on, the slots for this Mac', async () => {
    const { governorNow, parseGovernor, DEFAULT_GOVERNOR } = await import('./heavy-jobs')
    expect(parseGovernor(undefined)).toEqual(DEFAULT_GOVERNOR)
    expect(parseGovernor({ slots: 7, holdBack: 'x' })).toEqual(DEFAULT_GOVERNOR)
    expect(governorNow(DEFAULT_GOVERNOR, 18, 4)).toEqual({ slots: 2, holdBack: false })
    expect(governorNow(DEFAULT_GOVERNOR, 18, 238)).toEqual({ slots: 1, holdBack: true })
  })
  it('hold back off: a busy Mac keeps the limit and nothing is delayed', async () => {
    const { governorNow } = await import('./heavy-jobs')
    expect(governorNow({ holdBack: false, slots: 'auto' }, 18, 238)).toEqual({
      slots: 2,
      holdBack: false
    })
    expect(governorNow({ holdBack: false, slots: 4 }, 18, 238)).toEqual({
      slots: 4,
      holdBack: false
    })
  })
  it('no limit: nothing queues, whatever the load', async () => {
    const { governorNow } = await import('./heavy-jobs')
    expect(governorNow({ holdBack: true, slots: 'none' }, 18, 238).slots).toBe(Infinity)
    expect(governorNow({ holdBack: true, slots: 3 }, 18, 4).slots).toBe(3)
  })
})
