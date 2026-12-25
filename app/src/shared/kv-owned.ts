/**
 * Settings main owns in the kv table. The window mirrors its localStorage into
 * the same table (renderer/main.tsx), and once copied one of these into
 * localStorage: from then on every new window wrote the stale copy back over
 * what main had saved. That is how a dot turned off in Settings came back on
 * every update (2026-10-21, caught writing `dot.enabled=1` 25 s after a
 * restart), and the same path could have switched computer use or Mail back
 * on. Main is the only writer of these; the mirror never reads or writes them.
 */
const OWNED = [
  // The prompt library, one row per prompt (main/prompt-library.ts).
  'promptLibrary.',
  // The PR auto-fix chats whose push guard is armed (main/pr-autofix.ts), kept across restarts.
  'prAutofix.',
  // What Auto picked for each chat, and what it ran before (main/auto-model.ts).
  'model.auto.',
  'dot.enabled',
  'dot.hotkey',
  'dot.talkHotkey',
  'app.hotkey',
  'app.sidebarKey',
  'computer.',
  'companion.',
  'connections.',
  'power.',
  'migrated.',
  // Cloud environments, which chat runs where, and each remote run's read offset (main/remote/).
  'remote.',
  'sim.',
  // The disk clean-up's switch, figures and lists, and the clean-up agent's mode (main/disk-sweep.ts,
  // disk-biggest.ts, cleanup-agent.ts): a stale copy written back could turn deleting on again.
  'disk.',
  'cleanup.',
  'cove.betaUpdates',
  'cove.partitions-merged',
  // Each conversation's browser (external-browser.ts). The window's copy used to be written back
  // over main's at every start, so a chat moved back to the built-in browser returned to Brave.
  'browser:',
  // The Conductor's one-time icon offer (main/index.ts project:icon-offer): picked or skipped.
  'iconOffer:',
  // A project's icon and the look before its last change, for Undo (main/project-look.ts).
  'icon:',
  'projectLook.',
  // Who titled each agent and its automatic renames (shared/agent-title.ts).
  'agentTitle.',
  // Whether the Conductor may answer low-risk asks itself (main/self-answer-setting.ts).
  'conductor.selfAnswer',
  // Whether the Conductor keeps CLAUDE.md / AGENTS.md lean, and which files it handed over (shared/agent-notes.ts).
  'conductor.leanNotes',
  'agentNotes.',
  // Which Conductors keep Auto-allow on across a restart (main/auto-allow.ts).
  'conductor.autoAllowKeep',
  // What each Conductor agent waits on (main/conductor-waits.ts). The window's copy was written
  // back at every start, so WD-374 kept a 3 Dec wait "already happened" (2026-12-14).
  'conductor.wait:',
  // The tests each agent is judged by, with their hashes (main/judged-tests.ts), and the finish
  // check's switch for every Conductor agent (main/finish-check.ts).
  'judged.tests:',
  'finishCheck.allWorkers',
  // The workspace (Space) on screen, remembered across restarts (main/store.ts).
  'space.active'
]

export function isMainOwnedKey(key: string): boolean {
  return OWNED.some((k) => (k.endsWith('.') || k.endsWith(':') ? key.startsWith(k) : key === k))
}
