import { describe, expect, it } from 'vitest'
import rows from './fixtures/stale-title-2026-12-11.json'
import { staleTitleLines, staleTitleOf, STALE_TITLES_HEADER, type TitleFacts } from './stale-title'
import { buildStateBlock } from './conductor-state-block'

const facts = (r: (typeof rows)[number]): TitleFacts => ({
  name: `#${r.n}`,
  title: r.title,
  open: !r.closed,
  recent: [r.summary]
})

describe('stale titles', () => {
  it('the screenshot: a beta title while the work ships the stable', () => {
    const s = staleTitleOf({
      name: '#380',
      title: 'Desktop beta 2.1.5-beta.2 release',
      open: true,
      recent: ['Cutting the stable now: 2.1.6 is bumped on main, the release run is building and I will check that 2.1.6 is Latest and not a prerelease.']
    })
    expect(s?.why).toMatch(/2\.1\.6/)
  })
  it('the screenshot: a title about a topic the agent left', () => {
    const s = staleTitleOf({
      name: '#377',
      title: 'Seamless Windows first run',
      open: true,
      recent: ['Now writing the Claude sign-in step: the installer finds the CLI, opens the login page and returns to the app once the token arrives.']
    })
    expect(s?.why).toMatch(/title's words/)
  })
  it('never a title the person set, a closed agent or too little to judge', () => {
    const f: TitleFacts = { name: '#1', title: 'Desktop beta 2.1.5-beta.2 release', open: true, recent: ['stable 2.1.6 release of the desktop app is building on main right now ok'] }
    expect(staleTitleOf({ ...f, byPerson: true })).toBeNull()
    expect(staleTitleOf({ ...f, open: false })).toBeNull()
    expect(staleTitleOf({ ...f, recent: ['2.1.6'] })).toBeNull()
  })
  it('a title that still fits stays', () => {
    expect(
      staleTitleOf({ name: '#2', title: 'Onboarding: drop dot, add skip', open: true, recent: ['The onboarding frame now has a skip button on every step and the dot slide is gone from setup.'] })
    ).toBeNull()
  })
  it('real agent list (60 agents of the superagent Conductor): flags a few, not most', () => {
    const lines = staleTitleLines(rows.map(facts))
    // The list is capped at 8 lines; count over the whole list instead.
    const all = rows.map((r) => staleTitleOf(facts(r))).filter(Boolean)
    expect(all.length / rows.length).toBeLessThan(0.3)
    // #347 "Release desktop 2.1.4-beta.5" now reports v2.1.5 as Latest.
    expect(all.some((s) => s!.name === '#347')).toBe(true)
    expect(lines.length).toBeLessThanOrEqual(8)
  })
  it('reaches Main on every message through the state block, whole', () => {
    const block = buildStateBlock({
      manifest: '',
      groups: [],
      staleTitles: ['#380 "Desktop beta 2.1.5-beta.2 release": its work is about 2.1.6 now'],
      memory: [],
      message: 'hello'
    } as never)
    expect(block.text).toContain(STALE_TITLES_HEADER.slice(0, 30))
    expect(block.text).toContain('#380')
  })
})
