import { describe, expect, it } from 'vitest'
import { kindOf, referencedNames, tempCounts, tempToRemove, type TempEntry } from './temp-cleanup'

const H = 3_600_000
const D = 24 * H
const now = 100 * D
const e = (name: string, ageMs: number, isDir = true, isLink = false): TempEntry => ({
  name,
  mtimeMs: now - ageMs,
  isDir,
  isLink
})

describe('whose an entry is', () => {
  it('knows Superagent’s scratch and kept files', () => {
    for (const n of [
      'cove-load-data-Ab3dE9',
      'sa-attach-x1Y2z3',
      'agy-sidecar-ABCDEF',
      'shown-a1b2c3',
      'sim-1795539582195.png',
      'cove-e2e-proj-qwerty'
    ])
      expect(kindOf(n)).toBe('scratch')
    expect(kindOf('superagent-pasted/paste-1-ab.png')).toBe('kept-file')
  })
  it('test copies of the kept folders and an e2e run folder are scratch (2026-12-21: 100 GB left in T)', () => {
    for (const n of [
      'superagent-pasted-0pG2nl',
      'superagent-uploads-Ab3dE9',
      'superagent-prompts-x1Y2z3',
      'cove-e2e-run-Q7CEaL',
      'cove-pick-data-HXyfKB'
    ])
      expect(kindOf(n)).toBe('scratch')
  })
  it('never other apps’ entries, nor anything nested or the kept folders themselves', () => {
    for (const n of [
      'TemporaryDirectory.ab12CD',
      'com.brave.Browser.x1y2z3',
      'playwright-artifacts-ABCDEF',
      'playwright_chromiumdev_profile-ABCDEF',
      'com.apple.WebKit.GPU+com.apple.x',
      'ibtoold-123',
      'superagent-pasted',
      'superagent-pasted/sub/file.png',
      'other-pasted/x.png',
      'cove-load-data-Ab3dE9x',
      'my-cove-thing-ABCDEF',
      'sim-12.png',
      'load-settings'
    ])
      expect(kindOf(n)).toBeNull()
  })
})

describe('what goes', () => {
  it('scratch after three hours, pasted images after seven days, never younger', () => {
    const list = [
      e('cove-load-data-AAAAAA', 25 * H),
      e('cove-load-data-BBBBBB', 2 * H),
      e('superagent-pasted/paste-1-aa.png', 8 * D, false),
      e('superagent-pasted/paste-2-bb.png', 6 * D, false),
      e('TemporaryDirectory.ab12CD', 90 * D)
    ]
    expect(tempToRemove(list, now).map((x) => x.name)).toEqual([
      'cove-load-data-AAAAAA',
      'superagent-pasted/paste-1-aa.png'
    ])
  })
  it('keeps what the Conductor’s memory names, and never follows a link', () => {
    const mem = [
      'Before/after: see /var/folders/x/T/superagent-pasted/paste-1-aa.png and cove-keep-proj-ZZZZZZ'
    ]
    const refs = referencedNames(mem)
    const list = [
      e('superagent-pasted/paste-1-aa.png', 30 * D, false),
      e('cove-keep-proj-ZZZZZZ', 30 * D),
      e('cove-x-data-LLLLLL', 30 * D, true, true)
    ]
    expect(tempToRemove(list, now, refs)).toEqual([])
  })
  it('counts ours and others', () => {
    expect(
      tempCounts([
        e('superagent-pasted', 0),
        e('cove-a-data-AAAAAA', 0),
        e('TemporaryDirectory.x', 0)
      ])
    ).toEqual({ ours: 2, others: 1 })
  })
})
