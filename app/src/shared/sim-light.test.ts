import { describe, expect, it } from 'vitest'
import { isLogStream, LIGHT_OFF, nextOffList, offListPlist, pipesNobodyReads } from './sim-light'

const POSTER = 'com.apple.PosterBoard'

describe('what stays off in a simulator', () => {
  it('switches the wallpaper gallery off and keeps what iOS wrote itself', () => {
    const r = nextOffList({ 'com.apple.pairedsyncd': false }, [], true)
    expect(r).toEqual({ list: { 'com.apple.pairedsyncd': false, [POSTER]: true }, mine: [POSTER], changed: true })
    expect(nextOffList(r.list, r.mine, true).changed).toBe(false)
  })
  it('switched off in Settings: only ours comes back', () => {
    const r = nextOffList({ [POSTER]: true, 'com.apple.newsd': true }, [POSTER], false)
    expect(r).toEqual({ list: { 'com.apple.newsd': true }, mine: [], changed: true })
  })
  it('leaves alone what somebody chose by hand, on or off', () => {
    expect(nextOffList({ [POSTER]: false }, [POSTER], true)).toMatchObject({ list: { [POSTER]: false }, changed: false })
    const off = nextOffList({ [POSTER]: true }, [], true)
    expect(off).toMatchObject({ mine: [], changed: false })
    expect(nextOffList(off.list, off.mine, false).changed).toBe(false)
  })
  it('never touches what an app under test uses', () => {
    for (const l of ['chronod', 'liveactivitiesd', 'apsd', 'usernotificationsd', 'healthd', 'assetsd', 'contactsd', 'storekitd', 'swcd', 'linkd'])
      expect(LIGHT_OFF).not.toContain(`com.apple.${l}`)
  })
  it('writes a plist', () => {
    expect(offListPlist({ b: true, 'a&': false })).toContain('<key>a&amp;</key>\n\t<false/>\n\t<key>b</key>\n\t<true/>')
  })
})

describe('log streams nobody reads', () => {
  it('only one whose parent is gone, and only `log stream`', () => {
    expect(isLogStream({ ppid: 1, args: '/usr/bin/log stream --predicate x --debug' })).toBe(true)
    expect(isLogStream({ ppid: 1, args: 'log stream' })).toBe(true)
    expect(isLogStream({ ppid: 88, args: '/usr/bin/log stream' })).toBe(false)
    expect(isLogStream({ ppid: 1, args: '/usr/bin/log show --last 1h' })).toBe(false)
    expect(isLogStream({ ppid: 1, args: 'node log stream' })).toBe(false)
  })
  it('only a pipe with no other end counts as unread', () => {
    const out = 'p10\nf1\ntPIPE\nn\np11\nf1\ntPIPE\nn->0x16058ef24f4f6a58\np12\nf1\ntREG\nn/tmp/app.log\np13\nf1\ntCHR\nn/dev/null\n'
    expect(pipesNobodyReads(out)).toEqual([10])
    expect(pipesNobodyReads('')).toEqual([])
  })
})
