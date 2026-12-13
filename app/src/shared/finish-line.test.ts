import { describe, expect, it } from 'vitest'
import { agentStatus, type StateInput } from './conductor-state'
import { stateLabel, type ConductorSession } from './conductor'
import { keptReason, notFinishedWords } from './close-guard'
import {
  FINISH_LINE_COOLDOWN_MS,
  finishLineLine,
  finishLineMessage,
  shouldTellFinishLine
} from './finish-line'

const base: StateInput = { closed: false, generating: false, background: 0 } as StateInput
function label(extra: Partial<StateInput>): string {
  const s = agentStatus({ ...base, ...extra })
  const c: ConductorSession = {
    chatId: 'x',
    title: 'x',
    ticket: 1,
    summary: '',
    status: 'idle',
    state: s.state,
    ...(s.why ? { stateWhy: s.why } : {}),
    updatedAt: 1
  }
  return stateLabel(c)
}
const guardMark = (kind: 'unsaved' | 'unmerged') => ({
  state: 'idle' as const,
  by: 'conductor' as const,
  why: 'kept open: work of its own is left',
  note: notFinishedWords(kind, keptReason(kind, [{ name: 'opencrew', n: 3 }]))
})

describe('the close gate note is never "Waiting · stopped before finishing"', () => {
  it('unsaved work: Stopped with its reason', () => {
    expect(label({ saved: guardMark('unsaved') })).toBe('Stopped · unsaved work')
  })
  it('unmerged commits: the real wait "not on main yet"', () => {
    expect(label({ saved: guardMark('unmerged') })).toBe('Waiting · not on main yet')
  })
  it("the person's own Not finished mark is unchanged", () => {
    expect(label({ saved: { state: 'idle', by: 'person', note: 'iPad check' } })).toBe(
      'Waiting · stopped before finishing'
    )
  })
})

describe('the finish line message', () => {
  it('tells a done agent to commit and push, or discard junk, its own call', () => {
    const m = finishLineMessage({ reviewer: false, reason: 'files changed: opencrew 3' })
    expect(m).toMatch(/commit and push/)
    expect(m).toMatch(/discard/)
    expect(m).toMatch(/Your call/)
  })
  it('a reviewer is never told to push', () => {
    expect(finishLineMessage({ reviewer: true, reason: '' })).not.toMatch(/push/)
  })
  it('only unsaved edits, once per leftover per cooldown', () => {
    const i = { kind: 'unsaved' as const, signature: 'a', now: 1_000_000 }
    expect(shouldTellFinishLine(i)).toBe(true)
    expect(shouldTellFinishLine({ ...i, kind: 'unmerged' })).toBe(false)
    expect(shouldTellFinishLine({ ...i, lastSig: 'a', lastAt: i.now - 60_000 })).toBe(false)
    expect(shouldTellFinishLine({ ...i, lastSig: 'b', lastAt: i.now - 60_000 })).toBe(true)
    expect(
      shouldTellFinishLine({ ...i, lastSig: 'a', lastAt: i.now - FINISH_LINE_COOLDOWN_MS - 1 })
    ).toBe(true)
  })
  it('the heartbeat line', () => {
    expect(finishLineLine(0)).toBeNull()
    expect(finishLineLine(2)).toMatch(/told 2 finished agents/)
  })
})

import { heartbeatDecision, PICK_UP_RULE } from './conductor-watch'
import { describeNotice } from './system-notice'

describe('the heartbeat picks up what agents left for the person', () => {
  const base = {
    now: 10_000_000,
    lastActivity: 10_000_000 - 11 * 60_000,
    promises: [],
    waiting: [],
    load1: 3,
    mainBusy: false,
    typing: false,
    lastSig: null
  }
  it('fires for Ready to check agents alone, lists them and says to pick them up', () => {
    const d = heartbeatDecision({
      ...base,
      ready: [
        {
          ticket: 177,
          title: 'Cross-platform tab parity',
          why: 'pushed; screenshots in .superagent/'
        }
      ]
    })
    expect(d.send).toBe(true)
    if (!d.send) return
    expect(d.text).toMatch(/#177 "Cross-platform tab parity": pushed/)
    expect(d.text).toContain(PICK_UP_RULE)
    expect(describeNotice(d.text).kind).toBe('heartbeat')
  })
  it('nothing waiting, nothing ready: quiet', () => {
    expect(heartbeatDecision(base).send).toBe(false)
  })
})

describe('the card names the repo and commit that keep it off main', () => {
  it('Done report + off-main commit: Waiting · not on main yet: <repo>, <commit>', () => {
    const offMain = 'superagent-ios: 1 commit off main (a1b2c3d Bump build 243)'
    const s = agentStatus({
      ...base,
      saved: { state: 'done', by: 'agent' },
      unmerged: 1,
      offMain
    })
    expect(s.state).toBe('waiting')
    expect(s.why).toBe(`not on main yet: ${offMain}`)
    const c = {
      chatId: 'x',
      title: 'x',
      ticket: 1,
      summary: '',
      status: 'idle',
      state: s.state,
      stateWhy: s.why,
      updatedAt: 1
    } as ConductorSession
    expect(stateLabel(c)).toBe(`Waiting · not on main yet: ${offMain}`)
  })
})

import { autoCloseDecision } from './conductor-autoclose'
import { personAsksToClose, quotedByPerson } from './conductor-close'
import { readyDeviceOnly } from './conductor-ready'

describe('proactive close (2026-12-13)', () => {
  const f = {
    now: 10_000_000, state: 'done' as const, handMark: false, reviewer: false, shipKnown: true,
    unmerged: 0, doneAt: 10_000_000 - 5 * 60_000, reportedAt: null, agentSeenAt: null, mainSeenAt: null
  }
  it('done and on main closes without a look when eager; never with commits off main or a hand mark', () => {
    expect(autoCloseDecision(f).close).toBe(false)
    expect(autoCloseDecision({ ...f, eager: true }).close).toBe(true)
    expect(autoCloseDecision({ ...f, eager: true, unmerged: 1 }).close).toBe(false)
    expect(autoCloseDecision({ ...f, eager: true, handMark: true }).close).toBe(false)
    expect(autoCloseDecision({ ...f, eager: true, now: f.doneAt + 30_000 }).close).toBe(false)
    expect(autoCloseDecision({ ...f, eager: true, reviewer: true }).close).toBe(true)
  })
  it('more ways of asking to close count', () => {
    for (const t of ['close what we dont need', 'delete the ones we dont need', 'remove the finished ones', 'clear the done ones'])
      expect(personAsksToClose(t), t).toBe(true)
    expect(personAsksToClose("why is #228 closed?")).toBe(false)
  })
  it('a verbatim quote of the last 30 min lifts the check; an invented one does not', () => {
    const now = 5_000_000
    const msgs = [{ text: 'ok please tidy this mess, wrap those up', ts: now - 60_000 }]
    expect(quotedByPerson(msgs, 'tidy this mess', now)).toBe(true)
    expect(quotedByPerson(msgs, 'close everything now', now)).toBe(false)
    expect(quotedByPerson([{ ...msgs[0], ts: now - 40 * 60_000 }], 'tidy this mess', now)).toBe(false)
  })
  it('only a real-device check left, work on main: Done with a device note', () => {
    const reply = 'All merged to main.\n\nNot verified on a real iPhone (camera path).\n\nREADY TO CHECK: scan a QR on a real iPhone'
    const base = { why: 'scan a QR on a real iPhone', reply, shipKnown: true, unmerged: 0 }
    expect(readyDeviceOnly(base)).toBe('device check')
    expect(readyDeviceOnly({ ...base, unmerged: 2 })).toBeNull()
    expect(readyDeviceOnly({ ...base, why: 'look at the new screen and approve it' })).toBeNull()
  })
})
