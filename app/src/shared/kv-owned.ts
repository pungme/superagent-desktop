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
  // Each project's Builds page as last read (main/builds.ts).
  'builds.',
  // The prompt library, one row per prompt (main/prompt-library.ts).
  'promptLibrary.',
  // The PR auto-fix chats whose push guard is armed (main/pr-autofix.ts), kept across restarts.
  'prAutofix.',
  // What each Ship check is about: its folder, its address (main/ship-state.ts).
  'shipCheck.',
  // What Auto picked for each chat, and what it ran before (main/auto-model.ts).
  'model.auto.',
  'dot.enabled',
  'dot.hotkey',
  'dot.talkHotkey',
  'app.hotkey',
  // Which agent events notify (main/notify-prefs.ts): the phone changes them with no window open.
  'notify.',
  'app.sidebarKey',
  'computer.',
  'companion.',
  // The Live Activity card's key under its first name: the window's copy is dropped, never written back.
  'cove.companion.workActivity',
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
  // The Computer's tabs an incognito chat worked in (main/browser-library.ts): a stale copy would save their pages.
  'browser.privateTabs',
  // The Conductor's one-time icon offer (main/index.ts project:icon-offer): picked or skipped.
  'iconOffer:',
  // A project's icon and the look before its last change, for Undo (main/project-look.ts).
  'icon:',
  'projectLook.',
  // Who titled each agent and its automatic renames (shared/agent-title.ts).
  'agentTitle.',
  // Everything the Conductor keeps, all written by main alone (the window's own keys are `cove.conductor.*`
  // and `conductorHidden:`). Listed one by one, each missed key came back from the window's stale copy: a
  // wait "already happened" (WD-374, 2026-12-14), and `conductor.held:` orders sent again to finished and
  // closed agents after every restart, one of them nine times (2026-12-18 to 25).
  'conductor.',
  // Which CLAUDE.md / AGENTS.md files the lean-notes offer handed over (shared/agent-notes.ts).
  'agentNotes.',
  // The tests each agent is judged by, with their hashes (main/judged-tests.ts), and the finish
  // check's switch for every Conductor agent (main/finish-check.ts).
  'judged.tests:',
  'finishCheck.allWorkers',
  // Which chats ran when the app stopped, loops to go on after an update, and what each chat was last seen
  // doing or owes (main/restart-resume.ts, loops.ts, conductor-tools.ts, lazy-copy.ts, asks.ts): a stale
  // copy would resume or ask again.
  'restartResume.',
  'resumeAfterUpdate',
  'loopsAfterUpdate',
  'finishLine:',
  'lazyCopy:',
  'sharedSnap:',
  'askLedger',
  'closeGuard.',
  // The workspace (Space) on screen, remembered across restarts (main/store.ts).
  'space.active'
]

export function isMainOwnedKey(key: string): boolean {
  return OWNED.some((k) => (k.endsWith('.') || k.endsWith(':') ? key.startsWith(k) : key === k))
}

/**
 * What the window writes and main may change too, from the phone, also while no window is open: the saved
 * splits (companion/lists-rpc.ts). For these the saved value wins over the window's copy when it starts.
 */
export const isSharedKey = (key: string): boolean => key === 'cove.splits'
