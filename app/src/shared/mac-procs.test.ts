import { describe, expect, it } from 'vitest'
import { appOf, findHeavy, parsePs } from './mac-procs'

const U1 = 'AAAAAAAA-1111-2222-3333-444444444444'
const U2 = 'BBBBBBBB-1111-2222-3333-444444444444'
const U3 = 'CCCCCCCC-1111-2222-3333-444444444444'
const sim = (u: string): string =>
  `/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Resources/bin/launchd_sim /Users/x/Library/Developer/CoreSimulator/Devices/${u}/data/var/run/launchd_bootstrap.plist`

// pid ppid cpu args
const PS = [
  `  1     0   1.0 /sbin/launchd`,
  ` 100     1  20.0 /Applications/SuperAgent.app/Contents/MacOS/SuperAgent`,
  ` 101   100 350.0 node /Users/x/proj/node_modules/.bin/vitest run`,
  ` 102   100 280.0 /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild -scheme App`,
  ` 200     1   2.0 /Applications/Xcode.app/Contents/MacOS/Xcode`,
  ` 201   200 300.0 /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild build`,
  ` 202   201 250.0 /Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swift-frontend -c`,
  ` 300     1   1.0 /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal`,
  ` 301   300   0.5 -zsh`,
  ` 302   301 190.0 node /Users/x/other/node_modules/.bin/playwright test`,
  ` 400     1  10.0 ${sim(U1)}`,
  ` 401   400 130.0 /Users/x/Library/Developer/CoreSimulator/Devices/${U1}/data/Containers/Bundle/App.app/App`,
  ` 500     1  60.0 ${sim(U2)}`,
  ` 501   500  40.0 SpringBoard`,
  ` 600     1   5.0 ${sim(U3)}`,
  ` 700     1 260.0 /Applications/Docker.app/Contents/MacOS/com.docker.backend`,
  ` 800     1 120.0 /Applications/Safari.app/Contents/MacOS/Safari`
].join('\n')

describe('heavy work outside Superagent', () => {
  const procs = parsePs(PS)
  const owner = (u: string): { agent?: string; otherProject?: boolean; name?: string } | null =>
    u === U1 ? { otherProject: true, name: 'iPhone 17 Pro' } : u === U2 ? { agent: '#105' } : null
  const r = findHeavy(procs, 100, owner)

  it('parses ps rows', () => {
    expect(procs).toHaveLength(17)
    expect(procs[2]).toEqual({
      pid: 101,
      ppid: 100,
      cpu: 350,
      args: expect.stringContaining('vitest')
    })
    expect(appOf('/Applications/Xcode.app/Contents/MacOS/Xcode')).toBe('Xcode')
  })

  it("leaves Superagent's own agents' work to the gate", () => {
    expect(r.outside.map((o) => o.name).join()).not.toMatch(/vitest|Superagent/)
  })

  it("names Xcode's build, a terminal's test run, another project's simulator and a CPU-hungry app", () => {
    const names = r.outside.map((o) => `${o.name} ${Math.round(o.cpu)}`)
    expect(names).toEqual([
      'xcodebuild 550',
      'Docker 260',
      'playwright (Terminal) 190',
      'Simulator iPhone 17 Pro (another project) 140'
    ])
  })

  it("an agent's own simulator goes on that agent's line; an idle one is not mentioned", () => {
    expect(r.agentSims).toEqual([{ who: '#105', cpu: 100 }])
    expect(r.outside.some((o) => o.name.includes('not Superagent'))).toBe(false)
  })

  it("knows Superagent's processes by the app's name too (SuperAgent.app), whatever pid it is given", () => {
    const blind = findHeavy(procs, 0, owner)
    expect(blind.outside.map((o) => o.name).join()).not.toMatch(/vitest|SuperAgent/)
  })

  it('apps under two cores are not named', () => {
    expect(r.outside.some((o) => o.name === 'Safari')).toBe(false)
  })
})

describe('crashReporterCpu', () => {
  it('sums ReportCrash and ReportCrashService, nothing else', async () => {
    const { crashReporterCpu } = await import('./mac-procs')
    const ps = [
      ' 41.5 /System/Library/CoreServices/ReportCrash',
      ' 30.0 /System/Library/PrivateFrameworks/CrashReporterSupport.framework/Versions/A/Resources/ReportCrashService',
      ' 99.0 /usr/bin/node',
      '  1.0 /bin/zsh'
    ].join('\n')
    expect(crashReporterCpu(ps)).toBeCloseTo(71.5)
    expect(crashReporterCpu('')).toBe(0)
  })
})
