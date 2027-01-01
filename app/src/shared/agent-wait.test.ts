import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  SOFT_RECHECK_MS,
  buildCommitIn,
  checkWait,
  inferWait,
  resolveUntil,
  installedExactly,
  parseWait,
  waitAction,
  wakeText,
  type WaitFacts
} from './agent-wait'
import { agentStatus, statusLine, waitPhrase } from './conductor-state'
import { buildStateBlock } from './conductor-state-block'
import { askThread } from './ask-link'

const REAL = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'agent-status-2026-12-01.json'), 'utf8')
) as { r233Wait: string; tags: string[]; installed: string }

const facts = (over: Partial<WaitFacts> = {}): WaitFacts => ({
  now: Date.parse('2026-12-01T17:00:00'),
  agent: () => 'waiting',
  desktopTags: REAL.tags,
  testflight: 240,
  installed: REAL.installed,
  ...over
})

describe('#233: "WAITING ON beta.89 (being prepared by #238) to reach your Mac", hours after it shipped', () => {
  const why = statusLine(REAL.r233Wait)!.why

  it('reads as the person installing beta.89, not as waiting on #238', () => {
    expect(inferWait(why)).toEqual({ kind: 'person_action', what: why, version: 'beta.89' })
  })

  it('a newer install does not establish an ambiguous older install', () => {
    const c = checkWait(inferWait(why), facts())
    expect(c).toEqual({ status: 'unknown' })
  })

  it('a bare beta remains unknown while the Mac runs beta.88', () => {
    expect(checkWait(inferWait(why), facts({ installed: '2.1.3-beta.88' }))).toEqual({
      status: 'unknown'
    })
  })

  it('its card says it already happened, never "waiting on beta.89"', () => {
    const s = agentStatus({
      closed: false,
      approval: false,
      ask: false,
      generating: false,
      background: 0,
      saved: { state: 'waiting', why, by: 'agent' },
      waitOver: 'this Mac runs 2.1.3-beta.90 (beta.89 or newer)'
    })
    expect(s.state).toBe('waiting')
    expect(s.why).toBe('already happened: this Mac runs 2.1.3-beta.90 (beta.89 or newer)')
    expect(s.check).toBe('Waiting on something that already happened')
    expect(waitPhrase(s.why)).toMatch(/^on something that already happened: this Mac runs/)
  })

  it('the agent is told once, and Main sees it under STALE WAITS', () => {
    const w = {
      spec: inferWait(why),
      text: why,
      since: 0,
      over: { what: 'beta.90 is out', stale: false, at: 1 }
    }
    const met = checkWait(
      { kind: 'person_action', what: 'install', version: REAL.installed },
      facts()
    )
    expect(waitAction(w, met, 10)).toBe('wake')
    expect(waitAction({ ...w, wokeAt: 5 }, met, 10)).toBe('none')
    expect(wakeText(w)).toMatch(/^\[Conductor\] What you waited for happened: beta.90 is out/)
    const block = buildStateBlock({
      chatId: 'm',
      now: 0,
      manifest: 'Agents:',
      staleWaits: [
        '- #233 "Cut CPU" waits on "beta.89 …", but it already happened: beta.90 is out.'
      ]
    } as never)
    expect(block.text).toContain('STALE WAITS')
    expect(block.text).toContain('#233')
  })
})

describe('waits Superagent can check', () => {
  it('another agent: done or closed after done is met; closed unfinished or gone is stale', () => {
    expect(
      checkWait({ kind: 'agent', agent: '238' }, facts({ agent: () => 'done' }))
    ).toMatchObject({ status: 'met' })
    expect(
      checkWait({ kind: 'agent', agent: '238' }, facts({ agent: () => 'closed' }))
    ).toMatchObject({ status: 'stale', what: '#238 is closed' })
    expect(
      checkWait({ kind: 'agent', agent: 'WD-9' }, facts({ agent: () => 'gone' }))
    ).toMatchObject({ status: 'stale' })
    expect(checkWait({ kind: 'agent', agent: '238' }, facts({ agent: () => 'working' }))).toEqual({
      status: 'open'
    })
  })

  it('local release tags alone cannot establish publication', () => {
    expect(
      checkWait(
        { kind: 'release', product: 'desktop', version: '2.1.3-beta.89' },
        facts({ installed: null })
      )
    ).toEqual({ status: 'unknown' })
  })

  it('a TestFlight build: only Xcode Cloud finishing that number, never a number in a title', () => {
    const wait = { kind: 'release', product: 'ios', version: '233' } as const
    expect(checkWait(wait, facts({ testflightBuilt: [233] }))).toEqual({
      status: 'met',
      what: 'Xcode Cloud finished TestFlight build 233'
    })
    for (const f of [{}, { testflight: 233 }, { testflightBuilt: [240] }, { testflight: null }])
      expect(checkWait(wait, facts(f))).toEqual({ status: 'unknown' })
    expect(checkWait({ kind: 'release', product: 'ios', version: '241' }, facts())).toEqual({
      status: 'open'
    })
    // A newer build without a known number may be that one: not "still open" for ever.
    const later = facts({ testflightUnnumbered: true })
    expect(checkWait({ kind: 'release', product: 'ios', version: '241' }, later)).toEqual({
      status: 'unknown'
    })
  })

  it('the installed version, a CI run, a time', () => {
    expect(installedExactly('2.1.3-beta.90', '2.1.3-beta.90')).toBe(true)
    expect(installedExactly('2.1.3-beta.91', '2.1.3-beta.90')).toBe(false)
    expect(
      checkWait(
        { kind: 'external', what: 'CI', ci_run: '123456789' },
        facts({ ciRun: () => 'success' })
      )
    ).toMatchObject({ status: 'met' })
    expect(
      checkWait(
        { kind: 'external', what: 'CI', ci_run: '123456789' },
        facts({ ciRun: () => 'running' })
      )
    ).toEqual({ status: 'open' })
    expect(checkWait({ kind: 'time', until: '16:00' }, facts())).toMatchObject({ status: 'met' })
    expect(checkWait({ kind: 'time', until: '21:00' }, facts())).toEqual({ status: 'open' })
  })

  it('reads the common waits from words', () => {
    expect(inferWait('#238 to finish the narrow-window fix')).toEqual({
      kind: 'agent',
      agent: '238'
    })
    expect(inferWait('beta.90 to be published')).toEqual({
      kind: 'release',
      product: 'desktop',
      version: 'beta.90'
    })
    expect(inferWait('TestFlight build 241 to process')).toEqual({
      kind: 'release',
      product: 'ios',
      version: '241'
    })
    expect(inferWait('the workflow run 19826401234 on main')).toMatchObject({
      kind: 'external',
      ci_run: '19826401234'
    })
    expect(inferWait("Apple's review")).toMatchObject({ kind: 'external' })
    expect(inferWait('a reply from Zoltan')).toMatchObject({ kind: 'other' })
  })

  it.each([
    ['TestFlight 1.0.5 to be published', '1.0.5'],
    ['iOS 1.0.5 on the App Store', '1.0.5'],
    ['App Store release of v1.1.0', '1.1.0'],
    ['iOS 1.0.20 to go out on TestFlight', '1.0.20'],
    ['TestFlight 10.2.0 to process', '10.2.0'],
    ['the person to install TestFlight 1.0.5 on the iPhone', '1.0.5']
  ])('"%s" is an iOS wait, never met by the desktop app of that number', (text, version) => {
    const spec = inferWait(text)
    expect(spec).toEqual({ kind: 'release', product: 'ios', version })
    const release = {
      repository: 'owner/desktop',
      version,
      state: 'published' as const,
      checkedAt: facts().now,
      publishedAt: '2026-01-01T10:00:00Z',
      artifact: 'https://github.com/owner/desktop/releases/download/x/app.dmg'
    }
    const all = facts({
      installed: version,
      testflight: 999,
      testflightBuilt: [105, 110, 1020],
      desktopRepository: 'owner/desktop',
      desktopRelease: release
    })
    expect(checkWait(spec, all)).toEqual({ status: 'unknown' })
  })

  it.each([
    "Apple's review of 1.1.0",
    'App Review to pass 1.1.0',
    '1.1.0 to come out of review',
    'Xcode Cloud to archive 1.1.0',
    'the phone app 1.1.0 to go live',
    '1.1.0 to reach the iPhones',
    'the Watch app 1.1.0',
    'Android 1.1.0 on Google Play',
    'external testers to get 1.1.0',
    // A Mac app at Apple is not the download on GitHub.
    "Apple's review of the Mac app 1.1.0",
    'the Mac App Store to show 1.1.0',
    '1.1.0 to reach your Mac from TestFlight',
    'the Mac to install the iPhone app 1.1.0'
  ])('"%s" is not the desktop release', (text) => {
    expect(inferWait(text)).toEqual({ kind: 'release', product: 'ios', version: '1.1.0' })
  })

  it.each([
    ['desktop 2.1.39 to be published, then the iPhone build', '2.1.39'],
    ['the iPhone fix needs desktop 2.1.39 to be published', '2.1.39'],
    ["after Apple's review, desktop 2.1.39 to be published", '2.1.39'],
    ['once TestFlight is out the Mac app 2.1.39 to be published', '2.1.39'],
    ['Mac 2.1.39 to be published (TestFlight has it)', '2.1.39'],
    ['the iPhone fix needs 2.1.39-beta.1 to be published', '2.1.39-beta.1'],
    ['2.1.39 to be published', '2.1.39']
  ])('"%s" is the desktop release, the iPhone beside it or not', (text, version) => {
    expect(inferWait(text)).toEqual({ kind: 'release', product: 'desktop', version })
  })

  it('an install on this Mac that mentions the iPhone keeps its version', () => {
    const what = 'restart the Mac into 2.1.39 so the iPhone reconnects'
    const spec = { kind: 'person_action', what, version: '2.1.39' }
    expect(inferWait(what)).toEqual(spec)
    expect(parseWait(spec)).toEqual(spec)
  })

  it('the same from the tool, and a desktop beta beside the iPhone stays a desktop wait', () => {
    for (const product of ['TestFlight', 'App Store', 'iPhone'])
      expect(parseWait({ kind: 'release', product, version: '1.0.5' })).toMatchObject({
        product: 'ios'
      })
    expect(parseWait({ kind: 'release', version: 'TestFlight 1.0.5' })).toMatchObject({
      product: 'ios'
    })
    expect(
      parseWait({ kind: 'person_action', what: 'install TestFlight 1.0.5', version: '1.0.5' })
    ).toEqual({ kind: 'person_action', what: 'install TestFlight 1.0.5' })
    expect(inferWait('2.1.39-beta.1 to be published, then the iPhone build')).toEqual({
      kind: 'release',
      product: 'desktop',
      version: '2.1.39-beta.1'
    })
  })

  it('parses the tool’s wait', () => {
    expect(
      parseWait({ kind: 'person_action', what: 'restart into beta.90', version: 'beta.90' })
    ).toEqual({
      kind: 'person_action',
      what: 'restart into beta.90',
      version: 'beta.90'
    })
    expect(parseWait({ kind: 'time', until: '' })).toBeNull()
  })
})

describe('free-text waits', () => {
  it('get one soft "still waiting?" to the agent after 2 h, never sooner, never twice', () => {
    const w = { spec: inferWait('a reply from Zoltan'), text: 'a reply from Zoltan', since: 0 }
    const c = checkWait(w.spec, facts())
    expect(c).toEqual({ status: 'unknown' })
    expect(waitAction(w, c, SOFT_RECHECK_MS - 1)).toBe('none')
    expect(waitAction(w, c, SOFT_RECHECK_MS)).toBe('ask')
    expect(waitAction({ ...w, askedAt: 1 }, c, SOFT_RECHECK_MS * 3)).toBe('none')
  })
})

describe('#233: an ask answered in words, then the agent moved on', () => {
  const ask = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'agent-status-2026-12-01.json'), 'utf8')
  ).r233Ask as string
  it('closes once its later report waits on something that is not the person', () => {
    const t = askThread([
      { kind: 'assistant', text: ask, at: 1 },
      { kind: 'user', text: 'ive restarted', at: 2 },
      { kind: 'assistant', text: 'On beta.88 since 11:52. Starting the sample.', at: 3 },
      { kind: 'assistant', text: REAL.r233Wait, at: 4 }
    ])
    expect(t[0].closed).toBe('resolved')
  })
  it('stays open while nobody wrote back; a typed message closes it even if the agent still waits', () => {
    expect(
      askThread([
        { kind: 'assistant', text: ask, at: 1 },
        { kind: 'assistant', text: REAL.r233Wait, at: 2 }
      ])[0].closed
    ).toBeUndefined()
    expect(
      askThread([
        { kind: 'assistant', text: ask, at: 1 },
        { kind: 'user', text: 'what does it change?', at: 2 },
        { kind: 'assistant', text: 'It restarts the app.\n\nWAITING ON your pick', at: 3 }
      ])[0].closed
    ).toBe('resolved') // 2026-12-11: any typed message takes the ask up; the agent re-asks if it still needs it
  })
})

// WD-374 (2026-12-14): "wake me after 08:30 UTC on 15 Dec", said on 14 Dec 16:32 UTC, was read as
// 08:30 today: "already happened: it is past 08:30" and a false wake a day early.
describe('a time wait keeps its date and zone', () => {
  const said = Date.UTC(2026, 11, 14, 16, 32)
  it('reads the day and the zone from its words', () => {
    const text = 'Prod digest runs 15 Dec 07:09 + 08:09 UTC — wake me after 08:30 UTC on 15 Dec'
    const spec = inferWait(text)
    expect(spec).toEqual({ kind: 'time', until: '08:30' })
    const at = resolveUntil('08:30', text, said)
    expect(at).toBe(Date.UTC(2026, 11, 15, 8, 30))
    const w = { kind: 'time' as const, until: '08:30', at: at! }
    expect(checkWait(w, facts({ now: said + 60_000 }))).toEqual({ status: 'open' })
    expect(checkWait(w, facts({ now: Date.UTC(2026, 11, 15, 8, 31) }))).toMatchObject({ status: 'met' })
  })
  it('other spellings: "Dec 15", an ISO day, CET, tomorrow', () => {
    expect(resolveUntil('09:09', 'runs Dec 15 at 09:09 CET', said)).toBe(Date.UTC(2026, 11, 15, 8, 9))
    expect(resolveUntil('07:00', 'the 2026-12-16 run at 07:00 UTC', said)).toBe(Date.UTC(2026, 11, 16, 7, 0))
    expect(resolveUntil('06:00', 'tomorrow at 06:00 UTC', said)).toBe(Date.UTC(2026, 11, 15, 6, 0))
    // "2 Jan" said in December is next year's.
    expect(resolveUntil('10:00', 'until 2 Jan 10:00 UTC', said)).toBe(Date.UTC(2027, 0, 2, 10, 0))
  })
  it('no date: the first such time after it was said, never earlier that day', () => {
    expect(resolveUntil('09:09', 'the cron at 09:09 UTC', said)).toBe(Date.UTC(2026, 11, 15, 9, 9))
    expect(resolveUntil('18:00', 'the run at 18:00 UTC', said)).toBe(Date.UTC(2026, 11, 14, 18, 0))
  })
})

describe('#268 (2026-12-15): "Xcode Cloud build of main 871de8d" stayed Waiting after a newer build shipped it', () => {
  const text = 'Xcode Cloud build of main 871de8d'
  it('reads the commit from the words', () => {
    expect(buildCommitIn(text)).toBe('871de8d')
    expect(buildCommitIn('Xcode Cloud TestFlight build of main 6dc03a0')).toBe('6dc03a0')
    expect(buildCommitIn('Apple review of 8.6.3')).toBeNull()
    expect(buildCommitIn('CI run of main 871de8d')).toBeNull()
  })
  it('is over once a TestFlight build contains the commit, whatever kind the agent filed it as', () => {
    for (const spec of [
      inferWait(text),
      { kind: 'other' as const, what: text },
      { kind: 'external' as const, what: text }
    ]) {
      const c = checkWait(spec, facts({ builtIn: () => ({ build: 583 }) }))
      expect(c).toEqual({ status: 'met', what: 'TestFlight build 583 already contains 871de8d' })
    }
  })
  it('can no longer happen as written once main moved on (a build of the tip carries it)', () => {
    const c = checkWait(inferWait(text), facts({ builtIn: () => ({ newer: '1b19f41' }) }))
    expect(c.status).toBe('stale')
  })
  it('stays open while it is the tip, and unknown when nothing can look', () => {
    expect(checkWait(inferWait(text), facts({ builtIn: () => null })).status).toBe('open')
    expect(checkWait(inferWait(text), facts()).status).toBe('unknown')
  })
})

describe('a wait that names its own kind (2026-12-17, WD-374)', () => {
  it('"time: <date> <clock>" is a time wait, not a release of the version in the rest', () => {
    const w = inferWait('time: 2026-12-18 08:30 UTC, then check sp_prod: dealDailySummaryManager on v2.1.75 answers 200')
    expect(w).toEqual({ kind: 'time', until: '08:30' })
  })
})
