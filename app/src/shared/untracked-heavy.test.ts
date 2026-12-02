import { describe, expect, it } from 'vitest'
import { processKind, untrackedHeavy, type PsRow } from './untracked-heavy'

// Shapes from the user's Mac, 2026-12-01 09:46 (ps -axo pid,ppid,pcpu,args).
const rows: PsRow[] = [
  { pid: 100, ppid: 1, cpu: 3, args: '/Users/x/.local/share/claude/versions/2.1/claude --output-format stream-json' },
  { pid: 101, ppid: 100, cpu: 0, args: '/bin/zsh -c node render.mjs square' },
  { pid: 3180, ppid: 101, cpu: 2, args: 'node render.mjs square' },
  { pid: 3346, ppid: 3180, cpu: 35, args: '/Users/x/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell --disable-field-trial-config' },
  { pid: 3614, ppid: 3346, cpu: 177, args: '/Users/x/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell --type=renderer' },
  { pid: 4930, ppid: 3180, cpu: 28, args: '/x/node_modules/ffmpeg-static/ffmpeg -y -loglevel error -f image2pipe' },
  { pid: 200, ppid: 1, cpu: 2, args: '/Users/x/.local/share/claude/versions/2.1/claude' },
  { pid: 22889, ppid: 200, cpu: 0, args: '/bin/zsh -c xcodebuild -project SuperAgent.xcodeproj build' },
  { pid: 23052, ppid: 22889, cpu: 1, args: '/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild -project SuperAgent.xcodeproj' },
  { pid: 23811, ppid: 23052, cpu: 3, args: '/Applications/Xcode.app/Contents/SharedFrameworks/SwiftBuild.framework/Versions/A/PlugIns/SWBBuildService.bundle/Contents/MacOS/SWBBuildService' },
  ...Array.from({ length: 10 }, (_, i) => ({
    pid: 40000 + i,
    ppid: 23811,
    cpu: 17,
    args: '/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swift-frontend -frontend -c A.swift'
  })),
  { pid: 300, ppid: 1, cpu: 1, args: '/Users/x/.local/share/claude/versions/2.1/claude' },
  { pid: 301, ppid: 300, cpu: 40, args: 'node /x/node_modules/.bin/vitest run src/a.test.ts' },
  { pid: 68469, ppid: 1, cpu: 36, args: '/Applications/SuperAgent.app/Contents/MacOS/SuperAgent' }
]

describe('untrackedHeavy', () => {
  it('names the kind of a process', () => {
    expect(processKind(rows[4].args)).toBe('e2e')
    expect(processKind(rows[5].args)).toBe('build')
    expect(processKind(rows[10].args)).toBe('xcode')
    expect(processKind(rows[0].args)).toBeNull()
    expect(processKind('/Applications/SuperAgent.app/Contents/Frameworks/SuperAgent Helper (Renderer).app/x')).toBeNull()
  })

  it('finds a render and a script-run Xcode build that hold no slot, not a light test run', () => {
    const roots = new Map([
      ['render', [100]],
      ['ios', [200]],
      ['light', [300]]
    ])
    const got = untrackedHeavy(rows, roots)
    expect(got).toEqual(
      expect.arrayContaining([
        { chatId: 'render', kind: 'e2e', cpu: 212 },
        { chatId: 'ios', kind: 'xcode', cpu: 174 }
      ])
    )
    // ffmpeg at 28% alone is under the bar; the vitest run of one file is too.
    expect(got.find((g) => g.chatId === 'light')).toBeUndefined()
    expect(got.find((g) => g.kind === 'build')).toBeUndefined()
  })

  it('counts SwiftPM builds and tests as Xcode work', () => {
    const tc = '/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr'
    expect(processKind(`${tc}/bin/swift-test --parallel`)).toBe('xcode')
    expect(processKind(`${tc}/bin/swift-build -c release`)).toBe('xcode')
    expect(processKind(`${tc}/bin/swift-run supercut`)).toBe('xcode')
    expect(
      processKind(`${tc}/libexec/swift/pm/swiftpm-testing-helper --test-bundle-path /x/.build/debug/CorePackageTests.xctest/Contents/MacOS/CorePackageTests`)
    ).toBe('xcode')
    expect(processKind('/usr/bin/swift-inspect')).toBeNull()
  })

  it('skips an agent that already holds a slot', () => {
    const got = untrackedHeavy(rows, new Map([['ios', [200]]]), new Set(['ios']))
    expect(got).toEqual([])
  })
})
