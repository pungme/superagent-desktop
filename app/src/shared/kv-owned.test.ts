import { describe, it, expect } from 'vitest'
import { isMainOwnedKey } from './kv-owned'

describe("main's own settings are kept out of the window's mirror", () => {
  it('covers the dot, computer use, Mail, the phone and power', () => {
    for (const k of [
      'dot.enabled',
      'dot.hotkey',
      'computer.enabled',
      'computer.sealed',
      'connections.appleMail',
      'companion.keepAwakeAlways',
      'power.lidAwake',
      'cove.betaUpdates',
      'migrated.chat_data',
      // A conversation's browser: the window's stale copy used to put Brave back at every start.
      'browser:ws1::chat1',
      'browser:ws1',
      'browser.privateTabs',
      // A Conductor agent's open wait: a stale copy brought back a 3 Dec wait (WD-374, 2026-12-14).
      'conductor.wait:47a2f711-c260-44ad-8699-20f6153b5aae',
      // A held order: the stale copy was sent to finished agents again after every restart (2026-12-25).
      'conductor.held:0a55b760-ab4c-4201-8a44-99a202e6a79f',
      'conductor.reviewRole:x',
      'conductor.leanNotes',
      'restartResume.running',
      'finishLine:x'
    ])
      expect(isMainOwnedKey(k), k).toBe(true)
  })
  it("leaves the window's own keys, and shared ones it writes, alone", () => {
    for (const k of [
      'dot.position',
      'cove.theme',
      'cove.model',
      'cove.onboarded',
      'simOpen:w1',
      'activeWorkspace',
      'browserFirst',
      'cove.linkTarget',
      'cove.agentBrowser',
      'cove.conductor.filter:w1',
      'conductorHidden:w1',
      'pendingBranch:x'
    ])
      expect(isMainOwnedKey(k), k).toBe(false)
  })
})
