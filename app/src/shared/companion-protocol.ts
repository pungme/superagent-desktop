/**
 * Wire protocol between Superagent desktop and its phone companion.
 *
 * Everything the phone ever sees is described here, and only here. The Swift
 * side (superagent-ios, Sources/Protocol/Frames.swift) mirrors these shapes;
 * the JSON fixtures in fixtures/companion/ are decoded by both test suites so a
 * change that breaks one side fails the other's tests.
 *
 * Shared between main and renderer (the Settings UI shows devices and pairing
 * payloads), so this module must stay free of Electron and Node imports.
 */

import type { WireMacAsk } from './mac-asks'
import type { BulkSettled, FolderStays } from './conductor-bulk-delete'
import type { TriageItem } from './conductor-triage'
import type { Contact, FieldDef } from './contacts'

export const PROTOCOL_VERSION = 1

// --- Events: the per-chat, append-only, sequence-numbered log ---------------

/** What a single entry in a chat's event log can be. */
export type WireEventKind =
  | 'user'
  | 'assistant'
  | 'thinking'
  | 'tool'
  | 'tool_result'
  | 'diff'
  | 'turn_end'
  | 'session'
  | 'notice'
  | 'approval'
  | 'approval_end'

export interface DiffHunk {
  removed: string[]
  added: string[]
}

export type WireEventData =
  | {
      kind: 'user'
      id: string
      text: string
      images?: { mediaType: string; size: number }[]
      from: 'desktop' | 'ios'
      /**
       * The message this one is answering, WhatsApp-style.
       *
       * Carried beside the text rather than inside it. The agent is told about
       * the quote by a blockquote prefixed to what it receives, but that prefix
       * is for the agent — a device rendering the conversation wants the quote
       * as its own thing so it can draw a chip, and wants `text` to be only
       * what the person actually typed.
       */
      replyTo?: { role: 'user' | 'assistant'; text: string }
      /**
       * Sent by Superagent itself (a Conductor notice such as "[Superagent] … went idle"), not typed
       * by the person: a device draws it as a quiet notice, not as the person's own bubble. Absent on
       * everything the person wrote and on events from before this field; old devices ignore it.
       */
      source?: 'superagent'
      /**
       * Written by the Conductor and routed to this agent (a brief, a follow-up), not typed by the
       * person: drawn as a quiet "From the Conductor" bubble. Absent on the person's own messages and
       * on events from before this field.
       */
      via?: 'conductor' | 'agent'
    }
  | { kind: 'assistant'; id: string; text: string }
  /** "Edit & resend": the events from number `from` up to, not including, `to` are gone from the chat. What
   *  came after those, before this event, stays. A phone from before does not know the kind and keeps
   *  showing them, as it does after an Edit in the window. */
  | { kind: 'cut'; from: number; to: number }
  | { kind: 'thinking'; id: string; text: string }
  | {
      kind: 'tool'
      id: string
      name: string
      /** The command or target itself ("ls -la", "a.ts"). */
      detail: string
      task?: TaskInfo
      /** The step in plain words ("List files"), when the agent gave one. */
      about?: string
      /**
       * On a Conductor routing call (send / spawn / merge / close): which session it names, so a
       * receipt can say "Sent to <title> #107" and not only what was sent. Absent from older Macs.
       */
      route?: { ticket?: number; chatId?: string; title?: string }
      /**
       * A worker's `agent_status` call (shared/agent-status.ts): where it stands, its ask. Main
       * reads it as its turn's last word; a device may skip the row. Absent from older Macs.
       */
      agentStatus?: import('./agent-status').AgentStatusCall
    }
  | {
      kind: 'tool_result'
      toolId: string
      ok: boolean
      summary: string
      /**
       * A screenshot tool's own picture, or one Claude's Read opened — the
       * bytes live beside the log (see attachments.ts, same store the user's
       * own sent pictures use), fetched over chat.image keyed by this toolId.
       */
      images?: { mediaType: string; size: number }[]
    }
  | { kind: 'diff'; id: string; file: string; hunks: DiffHunk[] }
  | {
      kind: 'turn_end'
      ok: boolean
      /** The automatic retries ran out and it waits for a message: not finished, whatever `ok` says. */
      paused?: boolean
      subtype: string
      costUsd?: number
      /** Every token the turn's requests carried, cache re-reads included. */
      tokens?: number
      /** What the turn added: fresh input, cache writes and replies (no cache re-reads). */
      tokensNew?: number
      /**
       * The live context when the turn ended: input + cache tokens of the last
       * request, i.e. what the next prompt will carry. `tokens` sums the whole
       * turn and can exceed the window several times over on a tool-heavy
       * turn; this is the number a context meter wants.
       */
      contextTokens?: number
    }
  | {
      kind: 'session'
      claudeSessionId: string
      model?: string
      commands?: string[]
      models?: { id: string; label: string; hint: string; older?: true }[]
    }
  /**
   * `ask`: the notice is about a question a phone can answer (use of a key, a saved login), with all
   * of its card. A phone from before draws `text`, which says to answer on the Mac.
   */
  | { kind: 'notice'; text: string; ask?: SecureAsk }
  /**
   * A file the agent handed to the user: a generated PDF, an export, a report.
   * Recorded when it opens one, so the conversation keeps it rather than the
   * file existing only as a path in some tool call. `workspaceId` and `path`
   * are what the phone needs to fetch it; `path` is relative to the project
   * when it sits inside one, absolute when it does not.
   */
  | {
      kind: 'file'
      id: string
      path: string
      name: string
      workspaceId?: string
      size?: number
      mediaType?: string
    }
  | {
      kind: 'approval'
      id: string
      toolName: string
      preview: string
      /** What it is about in one plain line ("Wants to run: git status"); `preview` is the full
       *  text. Absent from older Macs; a phone that does not know it shows `preview` as before. */
      line?: string
      /** Why it needs a careful look ("force push", "deletes recursively"), when it does. */
      risk?: string
      /** Why the Mac asks here at all (an Apple Watch message started the work): shown on the card, and
       *  a yes is then for this one alone, so the phone offers no "Allow for this turn". */
      why?: string
      /** 'browser': the agent asks to use the user's own browser (toolName is
       *  its name, preview the reason). Phones that don't know it show the
       *  plain yes/no card, which answers it correctly. */
      approvalKind: 'guardrail' | 'permission' | 'handoff' | 'browser'
      expiresAt: number
    }
  | {
      kind: 'approval_end'
      id: string
      outcome: 'approved' | 'denied' | 'expired'
      by: 'desktop' | 'ios'
      /** Nobody answered, and `approval.again` {id} can put it up once more. */
      again?: boolean
    }

/**
 * A question only a verified answer may settle (main/secure-answer.ts). Never a key's value or a
 * password: names, and the exact command. The phone digests what it shows and signs that, so every
 * field here is in the digest: adding one means a new version of it on both sides.
 */
export interface SecureAsk {
  /** This one request; never used again, not after a restart either. */
  id: string
  what: 'key' | 'login'
  title: string
  /** The whole command and how the key gets to it, or the sign-in with its page. Never cut. */
  command: string
  note: string
  /** What the agent says it is for ('' when it said nothing): its claim, drawn as a quote. */
  says: string
  agent: string
  project: string
  chat: string
  expiresAt: number
}

/** The same card for turning on Auto-allow from a phone (main/companion/auto-allow-phone.ts). `what` is in the
 *  digest and its id is known there only: a signature for one is no good for the other. */
export type AutoAllowAsk = Omit<SecureAsk, 'what'> & { what: 'auto-allow' }

/** A persisted, replayable entry. `seq` is per chat and strictly increasing. */
export interface WireEvent {
  chatId: string
  seq: number
  ts: number
  data: WireEventData
}

// --- Summaries the phone lists ---------------------------------------------

export interface WireGroup {
  id: string
  name: string
  color: string
  workspaces: WireWorkspace[]
}

export interface WireWorkspace {
  id: string
  name: string
  path: string
  /**
   * Archived on the Mac: out of every list there, kept whole (folder, chats, Conductor). A client
   * hides it; a message the person sends to one of its chats brings it back. Absent otherwise.
   */
  archived?: boolean
  /** 'desktop' is the Computer row: the agent that drives the whole Mac. */
  kind: 'app' | 'browser' | 'desktop'
  status: 'idle' | 'working' | 'needs-you'
  /** Current git branch, when the project is a repository. */
  branch?: string | null
  /** Browser projects: the site they live on (for a favicon). */
  browserUrl?: string | null
  /** Git repos one level inside a code project (a folder of repos), as the sidebar's tree. */
  /** `cloning`: a clone still in progress, with no branch yet. */
  subrepos?: { name: string; path: string; branch: string | null; cloning?: boolean }[]
  /**
   * Changes whenever the project's icon is set or reset on the Mac (a short hash of it; '' for the
   * icon found in the folder). The phone keys its icon cache on it, so a new icon shows at once.
   */
  iconRev?: string
  /**
   * The workspace (Space) this project belongs to. A phone shows only the one it has selected.
   * Absent from older Macs, and from the Computer row (which no workspace owns).
   */
  spaceId?: string
}

/** One of the person's workspaces (work, hobby…), as `spaces.list` answers. */
export interface WireSpace {
  id: string
  name: string
  position: number
  /**
   * What it wears in the switcher: the project picture most of its projects share, else letters.
   * Neutral (Default) carries its letters too, unique among the workspaces; absent from older Macs.
   */
  icon:
    | { kind: 'neutral'; text?: string }
    | { kind: 'letters'; text: string; color: string }
    | { kind: 'image'; dataUri: string }
}

/** `fs.dirs`: one folder on the Mac, for picking a project. */
export interface WireDir {
  name: string
  path: string
  /** It has a .git — the sidebar would show a branch chip. */
  repo: boolean
}

export interface WireChat {
  id: string
  workspaceId: string
  title: string | null
  updatedAt: number
  /** Pinned conversations sort before unpinned ones on every client. */
  pinned?: boolean
  /**
   * The Pinned list's order: sorted by this, newest first, on every client —
   * reordering rewrites it. Without it the phone sorted pins by last activity
   * and ignored the order you set. Absent from older Macs.
   */
  pinnedAt?: number | null
  /**
   * Archived on the Mac: kept whole, out of every list until it is unarchived or gets a message
   * (which brings it back). A client hides it from its lists; search may still find it. Absent
   * from older Macs and when not archived.
   */
  archived?: boolean
  /** Whether a claude process is alive for this chat right now. */
  live: boolean
  /** The last thing said in it, for the list row. */
  preview?: string | null
  /**
   * Which copy of the project this chat is in: '' for the project folder
   * itself, otherwise the worktree's path. The phone needs it to tell the
   * folder's own chat — the one the project row opens — from a chat on a
   * branch, which it could only guess at before. Absent from older Macs.
   */
  cwd?: string
  /**
   * Waiting for its first message to cut its branch. It has no cwd yet, exactly
   * like the folder's own chat, so without this the phone would mistake a new
   * conversation for the one the project row opens — the same trap the window's
   * sidebar has to step around.
   */
  pending?: boolean
  /**
   * Which agent this conversation runs on. The phone's model and mode pickers
   * are Claude Code's, and it had no way to know a conversation was on Codex —
   * so it sent settings the other agent refuses to start with. Absent from
   * older Macs, which is why the Mac also drops a setting that does not belong.
   */
  provider?: 'claude' | 'codex' | 'antigravity'
  /** The /loop running in this conversation, if any. Absent from older Macs. */
  loop?: WireLoop | null
  /**
   * Conductor: this chat is a project's Main ('main') or one of its numbered worker sessions
   * ('session', with `ticket`; `closed` once it was closed). Absent from older Macs and for
   * ordinary chats.
   */
  conductor?: 'main' | 'session'
  ticket?: number
  closed?: boolean
  /** In the sidebar's Favorites (starred by hand, or added by the daily sweep). Absent from older Macs. */
  favorite?: boolean
  /** When it was starred or last worked in: Favorites list newest first by this. */
  favoriteAt?: number | null
  /**
   * The workspace (Space) a chat of the Computer row lives in (its project's chats follow the
   * project's `spaceId`). Absent from older Macs.
   */
  spaceId?: string
}

/** A /loop repeating a prompt in a conversation until it's stopped (see main/loops.ts). */
export interface WireLoop {
  prompt: string
  /** Fixed interval between rounds; null when the agent paces itself. */
  intervalMs: number | null
  /** Rounds sent so far, this one included. */
  count: number
  /** When the next round is due, when one is scheduled. */
  nextAt: number | null
  /** Held: the round in flight finishes, no new one starts until resumed. Absent from older Macs. */
  paused?: boolean
  /** Rounds in a row that found nothing to do; each one lengthens the wait. Absent from older Macs. */
  quiet?: number
  /** Held because the agent cannot go on without the person; their next message resumes it. */
  needsUser?: boolean
}

/** An event on Superagent's calendar (`today.get`). */
export interface WireCalendarEvent {
  id: string
  title: string
  /** YYYY-MM-DD (all day) or YYYY-MM-DDTHH:mm, in the Mac's local time. */
  start: string
  end: string | null
  allDay: boolean
  notes: string
  color: string | null
}

/** `today.get`: the day's events (for `date`, YYYY-MM-DD) and every project's open to-dos. */
export interface WireToday {
  date: string
  events: WireCalendarEvent[]
  cards: unknown[]
}

/** A skill or slash command an agent on the Mac can run (`skills.list`). */
export interface WireSkill {
  name: string
  description: string
  /** claude.ai: synced from the account at claude.ai, managed there. */
  scope: 'global' | 'project' | 'claude.ai'
  kind: 'skill' | 'command'
}

/** A prompt set aside with Save for later, newest first in a chat's list. */
export interface WireSavedPrompt {
  id: string
  text: string
  /** When it was set aside, ms since 1970. */
  at: number
}

/** One prompt of the library (shared/prompt-library.ts), in the order the Mac shows them. */
export interface WireLibraryPrompt {
  id: string
  name: string
  text: string
  createdAt: number
  updatedAt: number
  usedAt?: number
  example?: true
  /** Only the start of the text is here (`length` = all of it): `prompts.get` has the whole. */
  cut?: true
  length?: number
  /** The blanks to fill in, brackets included, in order; the Mac's rules say what is one. */
  blanks?: string[]
}

/** The Mac's battery; the Mac leaves it out when it has none. */
export interface WireBattery {
  /** 0 to 100. */
  percent: number
  /** On the charger (the battery may still be filling). */
  pluggedIn: boolean
}

export interface WirePackages {
  agents?: number
  history?: number
  lists?: number
  panels?: number
  macSettings?: number
  /** The Builds page (`builds.*`). */
  builds?: number
  /** The person's own apps (`apps.*`). */
  apps?: number
}

export interface WireMachine {
  name: string
  appVersion: string
  protocol: number
  /**
   * Present, and true, only while Remote control is switched on at this Mac
   * (Settings → Phone). A Mac from before, or with it off, leaves it out, and
   * the phone shows no "Control this Mac".
   */
  remoteControl?: boolean
  /**
   * The prompt library this Mac answers for (main/companion/library-rpc.ts), absent from a Mac from
   * before; the phone then shows nothing of it and asks nothing. 1 = `prompts.list` {have?: rev}
   * answers {rev, same: true} or {rev, total, prompts: WireLibraryPrompt[]}; `prompts.get` {id};
   * `prompts.save` {id?, base?, name, text} answers {prompt, existed?}, {conflict: the Mac's
   * newer one} or {gone: true}; `prompts.remove` / `prompts.restore` / `prompts.used` {id};
   * `prompts.examples`. A phone with the hello cap 'prompts' hears `{t:'prompts', rev}` on a change.
   */
  promptLibrary?: number
  /** 1: `activity.facts`, `activity.register`, `activity.forget` (main/companion/work-activity.ts). 2: also `activity.standby`, a card started by a push, and `activity.forget` with `all`. */
  workActivity?: number
  /**
   * What this Mac answers of each phone work package (main/companion/<name>-rpc.ts), each with a
   * level of its own. A package at 0, or a Mac from before, is absent: the phone shows nothing of it.
   */
  packages?: WirePackages
  /**
   * 1 = a phone can answer keys and logins (main/companion/secure-approvals.ts):
   * `approval.enroll` {key: P-256 public key, x9.63, base64} once per pairing;
   * `approval.secure` {id, approve, digest, sig?} (sig: required for a yes);
   * `approval.again` {id} puts a question nobody answered in time up once more.
   * 2 = also `approval.card` {id} -> {ask: SecureAsk}: the card that waits, wherever it is in the chat
   * (`gone` when it was answered or ran out, `unavailable` when it is too long for a phone).
   */
  approvals?: number
  /**
   * The Conductor methods this Mac answers: 1 = get/routing/enable/messages/send/session/memory/merge,
   * 2 = also `conductor.overview` and `conductor.image`, and `route` on a Conductor receipt's tool event,
   * 3 = also `review` on each session of `conductor.get` ({state: reviewing|verified|needs-fixes|inconclusive, verdict, summary, …})
   * and `reviewing` / `needsFixes` counts on a `conductor.overview` project,
   * 4 = also `state` (working | needs-you | waiting | idle | done | closed) and `stateWhy` on each session of
   * `conductor.get`, and `waiting` / `idle` / `done` counts on a `conductor.overview` project; `needsYou` and
   * `working` now count the same honest states (a flagged decision is needs-you, a live background build is
   * working). `status` keeps its four values for older phones (waiting and done read as idle).
   * 5 = a session is needs-you ONLY while it carries the request itself (2026-11-30): `ask`
   * ({question, next?, multiple, options: [{label, hint?}]}, an open ask block; `next` is one line on
   * what the agent does after the choice) or `approval` ({requestId, preview, line, risk?, root?}, a
   * permission prompt). A plain-text question is never needs-you. Answer an ask with `conductor.send`
   * {chatId, text: the option's label or the person's own words}, a permission with
   * `approval.answer` {id: requestId, approve}. Both go as soon as the agent moves on or its turn ends.
   * All optional: a phone that does not know them ignores them.
   * 6 = one question wherever it shows (2026-11-30): `asks.views` {asks: [{chatId, at?, spec:
   * {question?, multiple?, options: [{label, hint?}]}}]} answers `{views: AskView[]}` (shared/ask-link.ts:
   * {state: 'open'|'answered'|'aside'|'gone', choice?: string[], via?, agent?: {chatId, ticket, title}}),
   * and `asks.answer` {chatId, at?, spec, text} answers it: the Mac claims it first and refuses with
   * `gone` when any copy was answered already (the agent's chat, its card, Main's relayed copy, a
   * phone). A relayed copy in Main's chat is the agent's own question: the Mac sends the answer to that
   * agent (`route: 'agent'`); otherwise the phone sends it into the chat itself (`route: 'self'`).
   * `deliver: true` (2026-12-21, an answer from a notification's button, no chat open to send in): the
   * Mac sends the answer to the chat itself after claiming it. Only a Mac that puts `ask` in its pushes
   * (sealed PushContent, category ASK) is ever asked this, so an older Mac never sees it.
   * Absent from a Mac from before; a phone then asks nothing of the newer methods.
   * 7 = the person's Conductor rules (2026-12-01, shared/conductor-rules.ts): `conductor.rules`
   * {workspaceId, action?: 'add'|'update'|'remove'|'restore', scope?: 'global'|'project', id?, text?,
   * enabled?} answers `{rules: [{id, scope: 'global'|'project', text, enabled, source}]}` (global first,
   * then the project's, each in order) after the change, if any.
   * 8 = `dictation.cleanup` (2026-12-01, shared/dictation-cleanup.ts): {raw, words?, before?, context?}
   * answers `{text, cleaned}`: what the phone heard, tidied by Claude Haiku on the Mac's Claude account
   * (fillers out, self-corrections applied, punctuation, lists, the vocabulary's spellings). `cleaned: false`
   * means the raw words came back (no account with room, no answer in 4 s): use them as heard. Text only,
   * never audio.
   * 9 = `conductor.seen` (2026-12-01, shared/conductor-close.ts): {chatId} tells the Mac the person on
   * the phone looked at this Conductor chat (opened an agent, kept its card open a few seconds, or
   * Main), so a finished agent can close once seen. Answers `{}`; a Mac from before answers
   * not-found and the phone ignores it.
   * 10 = removing a project's Conductor (2026-12-01, shared/conductor-remove.ts):
   * `conductor.removePreview` {workspaceId} answers `{name, agents, running: [{chatId, title, ref}]}`
   * for the confirm sheet; `conductor.remove` {workspaceId} answers `{running}` (Main stops, its agents
   * become ordinary chats and keep running, nothing is deleted); `conductor.restore` {workspaceId} is
   * the Undo, for a few minutes after (`{restored: false}` once it can no longer be). The phone offers
   * Remove only from a Mac at 10 or later.
   * 11 = custom groups in the agents list (2026-12-01, shared/agent-groups.ts): `conductor.get` carries
   * `groups` ([{id, name, icon?, by: 'person'|'conductor', at, members: [chatId]}]) and each session its
   * `group` id. List order: Needs you (always, grouped or not), then the groups oldest first (inside each
   * the state order, then the newest activity), then the state groups. `conductor.group` {workspaceId,
   * action: {kind: 'create', name, icon?, members} | {kind: 'add', id, members} | {kind: 'remove',
   * members} | {kind: 'rename', id, name?, icon?} | {kind: 'delete', id}} changes them as the person
   * and answers `{groups}`.
   * 12 = `conductor.send` takes `images` ([{mediaType, data}], up to 6) beside or instead of `text`: a
   * picture from the agent card's composer on the phone (2026-12-16).
   * 13 = `conductor.autoAllow {workspaceId, on, keep?}` and `autoAllow {on, keep}` in the Conductor's
   * state: the phone shows and flips the Auto-allow switch; `project.setLook {id, icon?: png data URI | null,
   * undo?}` changes a project's icon from the phone; `conductor.agent {workspaceId, chatId, action: mark | keepGoing |
   * keepUntilDone | startNow | runNow, state?, note?, on?}` does the agent card's ⋯ actions (2026-12-16).
   * 14 = `selfAnswer` in the Conductor's state and `conductor.selfAnswer {workspaceId, on?}` answering
   * `{on}`: the per-Conductor "Answers: Off / Obvious" (main/self-answer-setting.ts), read (no `on`) or set
   * from the phone's composer pill and Settings; a set tells every window (2026-12-21).
   * 15 = the delete confirmation on the phone (2026-12-26, main/conductor-bulk-asks.ts): the
   * `bulkDelete` frame (hello cap 'bulk-delete') and `conductor.bulkDelete` with one of
   * {triage: requestId} | {answer: requestId, ids: [chatId] | null} | {undo: batchId}.
   * 16 = `chat.delete {chatId, changes?: 'ask' | 'keep' | 'throw'}` answering ChatDeleteResult
   * (2026-12-26, main/companion/chat-delete.ts): a chat with changes that were not kept is deleted
   * only with 'keep' or 'throw'. Without `changes` (an older phone) it is refused in words. A Mac
   * below 16 ignores `changes` and deletes: the phone must warn before it sends anything.
   * 17 = the Mac's other questions on the phone (2026-12-27, main/companion/mac-asks.ts): the `macAsks`
   * frame (hello cap 'mac-asks', all that are open), `macAsk.open {kind: 'close' | 'delete', workspaceId,
   * chatId}` answering `{ask?, text?}` (neither: done), `macAsk.answer {id, button, ids?}` the same.
   * `conductor.session` with 'close' stays as it was: an agent that holds work is refused.
   * 18 = `conductor.get {workspaceId, decisions: 1}` adds `decisions: {v: 1, open: [...]}` (2026-12-30,
   * shared/decisions.ts phoneFeed): everything that waits for the person in that project, in order, each with a
   * stable `id`: every open request of an agent (a session carries only its newest) and the Conductor's own
   * (`main: true`). Answered by the same routes as before: `approval.answer`, `approval.secure`, `asks.answer`.
   * A phone that finds no `decisions`, or a `v` it does not know, goes by the sessions.
   */
  conductor?: number
}

/** The "Delete 31 closed agents?" confirmation as the phone draws it (main/conductor-bulk-asks.ts). */
export interface WireBulkAsk {
  requestId: string
  workspaceId: string
  /** BulkFilter's kind: it words the title. */
  filter: 'closed' | 'closed-before' | 'numbers' | 'chats'
  /** The Conductor asked for it, not the person's own click. */
  by?: 'agent'
  items: {
    chatId: string
    ticket: number | null
    title: string
    closedAt: number | null
    outcome: 'go' | 'tick' | 'refuse'
    flag?: string
    /** Its folder goes too. Left out by a Mac before 2026-12-31: not known, so say nothing of folders. */
    hasFolder?: boolean
    /** Said to stay, and why; the check's items (`sorted`) can carry it too. */
    folderStays?: FolderStays
  }[]
  missing: number[]
  projectEdits?: { count: number; files: string[]; beforeAgents: boolean }
  /** Where the check stands: how far, or what it found for every `tick` agent. */
  progress?: { done: number; total: number }
  sorted?: TriageItem[]
  failed?: boolean
}

/** A confirmed delete that can still be undone; `ms` from now. */
export interface WireBulkUndo {
  batchId: string
  workspaceId: string
  ids: string[]
  ms: number
  label?: string
}

export type WireBulkEvent =
  /** Everything open now (after hello); replaces what the phone held. */
  | { type: 'state'; asks: WireBulkAsk[]; undo: WireBulkUndo[] }
  | { type: 'ask'; ask: WireBulkAsk }
  | { type: 'progress'; requestId: string; done: number; total: number }
  | { type: 'sorted'; requestId: string; items: TriageItem[]; failed?: boolean }
  | BulkSettled
  | { type: 'pending'; undo: WireBulkUndo }
  | {
      type: 'done'
      batchId: string
      workspaceId: string
      undone: boolean
      removed: number
      kept: number
      label?: string
      /** Folders that are still there, in words; shown after the result. */
      note?: string
    }

// --- Frames: what travels over the (encrypted) socket -----------------------

/** Phone → Mac */
export type ClientFrame =
  | {
      t: 'hello'
      v: number
      device: string
      token: string
      app: string
      /**
       * What this phone understands beyond the base protocol: 'chats-delta', 'rekey', 'direct'. Absent from older apps.
       * 'send-only': the share sheet. It sends what was shared and leaves, so its welcome carries no
       * projects and no chats (half a megabyte on a big Mac) and nothing else but answers follows.
       */
      caps?: string[]
    }
  | { t: 'pair'; device: { id: string; name: string; model: string; pushToken?: string } }
  /**
   * `afterTs` is the time of the phone's event numbered `afterSeq`. A cleared
   * conversation starts numbering again at 1, so the number alone cannot tell
   * "caught up to 40" from "holding 40 events of what was there before".
   *
   * `tail`, from a phone holding nothing of this chat (afterSeq 0): send only
   * the last that many events. A long conversation is thousands of events, and
   * a phone opening it for the first time was sent every one before it could
   * show the end.
   */
  | { t: 'subscribe'; chatId: string; afterSeq: number; afterTs?: number; tail?: number }
  | { t: 'unsubscribe'; chatId: string }
  | { t: 'req'; id: string; method: RpcMethod; params?: unknown }
  | { t: 'ping' }

/** Mac → Phone */
export type ServerFrame =
  | { t: 'welcome'; machine: WireMachine; tree: WireGroup[]; chats: WireChat[] }
  | { t: 'paired'; token: string; machine: WireMachine }
  /**
   * Replace the pairing secret (base64url) with this one. Sent only to a phone whose hello caps
   * include 'rekey', after welcome. The phone keeps it for its next connection; the Mac still
   * accepts the old one until a frame opens with the new one.
   */
  | { t: 'rekey'; secret: string }
  /**
   * Where this Mac listens for a phone on the same Wi-Fi (main/companion/direct-server.ts): private
   * IPv4 addresses, no name. `hosts` empty: nowhere now, forget what you had. Sent after welcome and
   * when it changes, only to a phone whose hello caps include 'direct'. `v` is the handshake's
   * version: a phone that does not speak it stays on the relay.
   */
  | { t: 'direct'; v: number; port: number; hosts: string[] }
  | { t: 'bye'; reason: 'unauthorized' | 'revoked' | 'version' | 'pairing-closed' }
  | { t: 'event'; event: WireEvent }
  | { t: 'delta'; chatId: string; text: string }
  /**
   * The conversation was emptied on the Mac: drop what you hold for it. Events
   * after this start again from 1.
   */
  | { t: 'reset'; chatId: string }
  /**
   * What is typed and unsent in a chat's composer, on the Mac or another
   * device. Sent when the phone subscribes ('' for an empty composer) and
   * whenever it changes while the phone is watching.
   */
  | { t: 'draft'; chatId: string; text: string }
  | { t: 'status'; workspaceId: string; status: 'idle' | 'working' | 'needs-you' }
  | { t: 'chats'; chats: WireChat[] }
  /**
   * Only the chats whose content changed since the list this phone holds (same chats, same
   * order). The phone replaces each by id. Sent only to a phone that said 'chats-delta'.
   */
  | { t: 'chatsDelta'; chats: WireChat[] }
  /** The project list again, after a project's name or icon changed on the Mac (shared/project-look.ts). */
  | { t: 'tree'; tree: WireGroup[] }
  /**
   * The agent called `open_file` and wants the user to see a file. `chatId`
   * scopes it to the conversation that asked, so a background chat's file does
   * not open over the one you are reading; null means the workspace's agent.
   */
  | { t: 'openFile'; workspaceId: string; path: string; chatId: string | null }
  | { t: 'browser'; browser: WireBrowser }
  | { t: 'simulator'; simulator: WireSimulator }
  /** Remote control: where the session stands. Sent on every change (see WireRemote). */
  | { t: 'remote'; remote: WireRemote }
  /** The Mac's battery, after welcome and whenever it changes; null: this Mac has none. */
  | { t: 'battery'; battery: WireBattery | null }
  /** Save for later: a chat's prompts set aside, whenever they change (on the Mac or a phone). */
  | { t: 'saved'; chatId: string; prompts: WireSavedPrompt[] }
  /** A chat's pins or its "Until done" changed on the Mac or another phone: ask again if it is on screen. */
  | { t: 'history'; chatId: string }
  /** The prompt library changed; only to a phone whose hello caps include 'prompts'. */
  | { t: 'prompts'; rev: string }
  /** Remote control: a piece of the Mac's screen, while a session is running. */
  | { t: 'screen'; frame: WireScreenFrame }
  /** A delete of agents that waits for the person, for phones whose hello said 'bulk-delete'. */
  | { t: 'bulkDelete'; event: WireBulkEvent }
  /** The clean-up questions open on the Mac, all of them, for phones whose hello said 'mac-asks'. */
  | { t: 'macAsks'; asks: WireMacAsk[] }
  | { t: 'res'; id: string; ok: true; result?: unknown }
  | { t: 'res'; id: string; ok: false; error: { code: RpcErrorCode; message: string } }
  | { t: 'pong' }

/**
 * What a conversation currently has open in the Mac's browser pane — the phone
 * shows the page above its chat the way the desktop shows it beside one.
 * `open: false` means the pane went away.
 */
export interface WireBrowser {
  chatId: string
  open: boolean
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  /** The page is in the person's own browser app ("Brave"): to look at, not to use from the phone. */
  app?: string
}

/** The iOS Simulator a conversation has open on the Mac, mirrored to the phone. */
export interface WireSimulator {
  chatId: string
  open: boolean
  udid: string
  /** "iPhone 17 Pro · iOS 26.5", for the mirror's title. */
  device: string
}

/** `sim.screenshot`: a still of the device the conversation has open. */
export interface WireSimulatorShot {
  udid: string
  device: string
  /** A whole `data:image/jpeg;base64,…` URL, as the Mac's own pane uses; empty when `unchanged`. */
  url: string
  /** As on WireBrowserShot. */
  digest?: string
  unchanged?: boolean
}

/**
 * What a planning tool call said, so the phone can keep a Tasks panel without
 * parsing tool inputs itself: TodoWrite carries the whole list, TaskCreate one
 * new item, TaskUpdate a status change.
 */
export interface TaskInfo {
  todos?: { text: string; status: string }[]
  subject?: string
  description?: string
  taskId?: string
  status?: string
}

/**
 * One checkout of a project: the folder you opened, or a branch cut from it.
 * The desktop's sidebar is a row per one of these, so the phone's is too.
 */
export interface WireWorktree {
  path: string
  branch: string | null
  /** The folder the project was opened as, rather than a branch cut from it. */
  main: boolean
  /** Where this branch merges home to. Null for main. */
  base: string | null
  /** The conversation happening in it, when there is one. */
  chatId?: string
  chatTitle?: string
}

/** A. Agents: run a whole Conductor from the phone (rows 3, 4, 5, 11, 12, 17, 18). Answered by main/companion/agents-rpc.ts; a name not answered yet is refused as unknown. */
export type AgentsMethod =
  /** {chatId} -> WireAgentDetails */
  | 'agents.details'
  /** {workspaceId, chatId?, to: account id | 'best'} -> WireAccountMove. Without chatId: every agent stuck on a used-up account. */
  | 'agents.moveAccount'
  /** {workspaceId} -> {}; refused in words when it is no plain fast-forward. That main is behind is `mainBehind` of `conductor.get`. */
  | 'agents.pullMain'
  /** {workspaceId} -> {chats}: the project's chats a Conductor could take over, newest first. */
  | 'agents.chats'
  /** {} -> {rules: WireAutoAllowRule[]} */
  | 'agents.autoAllowRules'
  /** {workspaceId, on, keep} -> {rules, ask?}; `ask`: nothing changed yet, sign it: {id, digest, sig} -> {rules}. */
  | 'agents.autoAllowRule'

/** One Conductor's Auto-allow switch. */
export interface WireAutoAllowRule {
  workspaceId: string
  project: string
  on: boolean
  /** Stays on after Superagent restarts. */
  keep: boolean
}

/** What an agent did (shared/agent-card.ts AgentDetails), cut to what a phone's link takes. */
export interface WireAgentDetails {
  report?: { text: string; at: number }
  /** The report is longer than what is here. */
  reportCut?: boolean
  steps: { at: number; tool?: string; text: string }[]
  instruction?: { text: string; at: number; notice?: boolean }
  background: number
  commits: { sha: string; subject: string; at: number }[]
  /** Commits not on main in all; `commits` holds the newest. */
  unmerged: number
}

export interface WireAccountMove {
  moved: { chatId: string; account: string }[]
  /** Why nothing, or not everything, moved. */
  why?: string
}

/** B. Chat: nothing in a chat needs the Mac (rows 2, 7, 10, 25). Answered by main/companion/history-rpc.ts; a name not answered yet is refused as unknown. */
export type HistoryMethod =
  | 'history.before'
  | 'history.untilDone'
  | 'history.pins'
  | 'history.pin'
  | 'history.editResend'
  | 'history.files'

/** `history.before`: events older than the ones asked with, oldest first. `atStart`: there are none before them. */
export interface WireHistoryPage {
  events: WireEvent[]
  atStart: boolean
}

/** `history.untilDone`. `hint`: what it does, in the Mac's words. `max`: the most times it is sent on in one run. */
export interface WireUntilDone {
  on: boolean
  count: number
  max: number
  note: string
  hint: string
}

/** `history.pins`, in the order of the conversation. No `seq`: the phone's log does not have it. */
export interface WirePin {
  id: string
  role: 'user' | 'assistant'
  text: string
  at?: number
  seq?: number
}

/** `lists.archived`. */
export interface WireArchive {
  chats: { id: string; archivedAt: number }[]
  /** `chats`: how many conversations are kept with it. */
  projects: { id: string; archivedAt: number; chats: number }[]
}

/** `lists.changes`: a chat's own copy of the project against the project. */
export interface WireChatChanges {
  /** 'unknown': the Mac cannot tell; `why` says so in words. */
  state: 'none' | 'changes' | 'unknown'
  /** The branch it was cut from and is kept on. */
  base: string | null
  commits: number
  /** The first of them; `total` counts all. A copy of several repos: `repo/path`. */
  files: { path: string; how: 'added' | 'changed' | 'deleted' }[]
  total: number
  /** The changed repos, in a project that is a folder of them. */
  repos?: string[]
  /** What was looked at: `lists.throwChanges` takes away this and nothing newer. */
  rev: string
  /** Its agent is at work now: neither Keep nor Throw away until it is done. */
  working?: boolean
  why?: string
}

export interface WireKeepResult {
  kept: boolean
  /** There was nothing the project did not have. */
  nothing?: boolean
  repos?: string[]
  /** It did not go through, in words; nothing was changed unless they say so. */
  why?: string
  /** The reason is a clash: the agent can be asked to sort it out. */
  clash?: boolean
  repo?: string
}

export interface WireThrowResult {
  thrown: boolean
  why?: string
  /** Something was written since `rev`: look again. */
  moved?: boolean
}

/** `lists.branchInfo`. */
export interface WireBranchLoss {
  branch: string
  base: string | null
  /** Commits that are in no other place the Mac compared it with (`base`), and their first lines. */
  commits: number
  subjects: string[]
  /** Files in its folder that were never committed. */
  unsaved: number
  folder: string | null
  rev: string
  /** It cannot be deleted, in words. */
  refused?: string
  /** git did not answer, so the counts above are not to be shown; `refused` says why. */
  unknown?: boolean
  /** `lists.mergeBranch` works on it. */
  canMerge?: boolean
}

/** C. Lists and branches: tidy projects and chats from the phone (rows 6, 9, 28 to 31). Answered by main/companion/lists-rpc.ts; a name not answered yet is refused as unknown. */
export type ListsMethod =
  /** When each archived chat and project was archived, newest first: `WireArchive`. The lists carry `archived`. */
  | 'lists.archived'
  /** `{workspaceId, archived}`. Refused in words while something in it runs. (Chats: `chat.archive`.) */
  | 'lists.archiveProject'
  /** `{chatId}` → `WireChatChanges`: what the chat's own copy holds that is not in the project. */
  | 'lists.changes'
  /** `{chatId}` → `WireKeepResult`. The chat stays, and goes on from the project as it is then. */
  | 'lists.keepChanges'
  /** `{chatId, rev}` → `WireThrowResult`. `rev` is the one the person was shown. The chat stays. */
  | 'lists.throwChanges'
  /** `{workspaceId, groupId, before}`: before that project, or last in the group for null. Answers nothing; the tree is pushed. */
  | 'lists.moveProject'
  /** `{groupId, before}`: before that group, or last for null. */
  | 'lists.moveGroup'
  /** `{[workspaceId]: {ahead, behind}}` for the projects with an upstream, as of the Mac's last fetch. */
  | 'lists.aheadBehind'
  /** `{chatId}`: empty the conversation; the chat stays. Its agent stops. */
  | 'lists.clearChat'
  /** `{workspaceId, branch}` → `WireBranchLoss`: what deleting it would lose. */
  | 'lists.branchInfo'
  /** `{workspaceId, branch, into?}` → `WireKeepResult`, refused when it would land on another branch than `into`: a branch with a folder and no chat, merged and removed. */
  | 'lists.mergeBranch'
  /** `{workspaceId, branch, rev}` → `WireThrowResult`, `rev` from `lists.branchInfo`. */
  | 'lists.deleteBranch'
  /** `{id?, chatIds, was?}` → `{id, chatIds}` | `{gone: true}`: a split's windows, new without an id. `was`: those the phone
   *  knew of. What the Mac opened or closed since is kept, and `chatIds` in the answer is what the split holds now. */
  | 'lists.saveSplit'
  /** `{id, was?}`: the split is taken apart; its chats stay. Not when it has a window that is not in `was`. */
  | 'lists.removeSplit'

/** D. Project panels: files, board, contacts, browser and simulator (rows 14, 15, 16, 20, 24). Answered by main/companion/panels-rpc.ts; a name not answered yet is refused as unknown. */
export type PanelsMethod =
  /** `{workspaceId, path, chatId?}` → `WireEditableFile`: the whole file, and which version of it this is. */
  | 'panels.fileOpen'
  /** `{workspaceId, path, chatId?, rev, text}` → `WireFileSaved`. `rev` is the one that was opened. */
  | 'panels.fileWrite'
  /** `{workspaceId}` → `WireContacts`. */
  | 'panels.contacts'
  /** `{workspaceId, id?, set, was?, note?, key?}` → `WireContactSaved`: new without an id. The same
   *  `key` again (its answer got lost) makes no second contact and no second note. */
  | 'panels.contactSave'
  /** `{id}`. */
  | 'panels.contactRemove'
  /** `{id}`: the card, with its pictures. */
  | 'panels.cardRemove'
  /** `{id, path}` → `{data}`: one of the card's pictures, as a JPEG in base64. */
  | 'panels.cardImage'
  /** `{id, name, data}` → the card. */
  | 'panels.cardImageAdd'
  /** `{id, path}` → the card. */
  | 'panels.cardImageRemove'
  /** `{chatId}` → `WireSimDevices`. */
  | 'panels.simDevices'
  /** `{chatId, udid}`: turned on in the background; the `simulator` frame says when it is there. */
  | 'panels.simStart'

export type WireEditableFile =
  | { ok: true; text: string; rev: string }
  /** It cannot be edited here, in words. */
  | { ok: false; why: string }

export type WireFileSaved =
  | { saved: true; rev: string }
  /** Nothing was written: the file is another than the one that was opened, or is gone. */
  | { saved: false; reason: 'changed' | 'gone' }

export interface WireContacts {
  contacts: Contact[]
  /** The project's own fields, in their order. */
  fields: FieldDef[]
}

export type WireContactSaved =
  | { saved: true; contact: Contact }
  /** Changed on the Mac since the phone read it: nothing was written; this is how it is now. */
  | { saved: false; contact: Contact }

export interface WireSimDevices {
  devices: {
    udid: string
    name: string
    /** "iOS 27 0" */
    runtime: string
    on: boolean
    /** This conversation has it. */
    mine: boolean
    /** Another conversation has it. */
    busy: boolean
  }[]
  /** The one being turned on for this conversation. */
  starting?: string
  /** The last one could not be turned on, in words. */
  failed?: string
}

/** `mac.notifications`: which agent events raise a banner on the Mac and a push on every phone. */
export interface WireNotifications {
  done: boolean
  needsYou: boolean
}

/** `mac.calendar`: an event with the time of its last change, which a save sends back as `base`. */
export interface WireEditableEvent extends WireCalendarEvent {
  updatedAt: number
}

export interface WireRoutineRun {
  id: string
  startedAt: number
  endedAt: number | null
  status: 'ok' | 'error' | 'running' | 'skipped'
  tokens: number
  summary: string | null
}

/** `mac.accountsOrder`. */
export interface WireAccountsOrder {
  /** 'smart': most allowance first, the person's order breaks ties. 'manual': their order, top first. */
  order: 'smart' | 'manual'
  /** Every agent's accounts in the one order used when one runs out. */
  line: { id: string; provider: 'claude' | 'codex' | 'antigravity'; name: string; needsAuth: boolean }[]
  /** The person made that order; false: each agent's accounts in turn. */
  custom: boolean
  /** Each agent's accounts in its order. The first is the one its new chats start on. */
  accounts: Record<'claude' | 'codex' | 'antigravity', string[]>
}

/** `mac.awake`. */
export interface WireAwake {
  /** A MacBook. False: there is no lid and nothing to show. */
  hasLid: boolean
  on: boolean
  /** Off, and macOS would ask for a password at the Mac: it cannot be turned on from the phone. */
  needsMac: boolean
  /** Under this battery percentage a closed Mac sleeps; 0 = never. */
  floor: number
  floors: number[]
}

/** `mac.limits`. */
export interface WireLimits {
  holdBack: boolean
  maxAgents: number | 'none'
  slots: number | 'auto' | 'none'
  maxAgentChoices: number[]
  slotChoices: number[]
  /** What 'auto' is on this Mac. */
  autoSlots: number
}

/** `mac.update`. */
export interface WireUpdate {
  current: string
  /** Downloaded, and installed by a restart. */
  ready: string | null
  /** Chats at work now: the restart stops them, and they carry on after it. */
  working: number
  /** Routines running now: the restart cuts the run off. */
  routines?: number
  /** Incognito chats, deleted when Superagent quits. A number only. */
  incognito?: number
  /** Where the update stands (`packages.macSettings` 2, as are the three below and `mac.updateCheck`). `idle`: not looked yet. */
  state?: 'idle' | 'checking' | 'downloading' | 'ready' | 'upToDate' | 'failed'
  /** The version being downloaded. */
  next?: string
  /** Of the download, 0–100. */
  percent?: number
  /** Why the check or the download failed, in plain words. */
  problem?: string
}

/** `mac.skillPrepare`: read and checked, nothing written yet. */
export interface WireSkillPreview {
  token: string
  canProject: boolean
  skills: {
    name: string
    description: string
    hasScripts: boolean
    extraFiles: number
    exists: { global: boolean; project: boolean }
  }[]
}

/** `mac.connections`. Status only: never a key, a token or an address. */
export interface WireConnections {
  items: {
    id: string
    group: 'mac' | 'cloud' | 'claude'
    name: string
    status: 'connected' | 'sign-in' | 'off' | 'missing' | 'problem'
    /** Who it is signed in as, or which account it belongs to. */
    detail?: string
  }[]
  /** Still being asked: ask again in a moment. */
  checking: boolean
}

/** E. This Mac and your day: settings, statistics, calendar, routines (rows 8, 13, 19, 21, 22, 23, 26, 27). Answered by main/companion/mac-settings-rpc.ts; a name not answered yet is refused as unknown. */
export type MacSettingsMethod =
  /** `{done?, needsYou?}` → `WireNotifications`; nothing given: only read. */
  | 'mac.notifications'
  /** `{from, to}` (YYYY-MM-DD, `to` not included) → `WireEditableEvent[]`. */
  | 'mac.calendar'
  /** `{id, base, …event}` changes one, `{key, …event}` adds one (the same `key` twice adds it once) → `WireEditableEvent`. */
  | 'mac.calendarSave'
  /** `{id}` */
  | 'mac.calendarRemove'
  /** `{id, prompt?, intervalMinutes?}` changes one, `{key, workspaceId, prompt, intervalMinutes}` adds one. */
  | 'mac.routineSave'
  /** `{id}` */
  | 'mac.routineRemove'
  /** `{id}` → `WireRoutineRun[]`, newest first. */
  | 'mac.routineRuns'
  /** One of `{order}`, `{provider, ids}`, `{line: ids}` (empty: each agent in turn), or nothing → `WireAccountsOrder`. */
  | 'mac.accountsOrder'
  /** `{on?, floor?}` → `WireAwake`. */
  | 'mac.awake'
  /** `{holdBack?, maxAgents?, slots?}` → `WireLimits`. */
  | 'mac.limits'
  /** → `WireUpdate`. */
  | 'mac.update'
  /** Look for a new version now → `WireUpdate`, at once; `mac.update` says how it goes. */
  | 'mac.updateCheck'
  /** `{version}`, the one the person was shown: quits and restarts Superagent on it. */
  | 'mac.updateInstall'
  /** `{days}` → what Settings → Statistics shows (main/store-reads.ts getDashboard). */
  | 'mac.statistics'
  /** `{url, provider, workspaceId?}` → `WireSkillPreview`. */
  | 'mac.skillPrepare'
  /** `{token, where, onConflict}` → `{installed: string[]}`. */
  | 'mac.skillInstall'
  /** `{name, scope, kind, provider, workspaceId?}`: to the Mac's Trash. */
  | 'mac.skillRemove'
  /** `{again?}` → `WireConnections`. */
  | 'mac.connections'

/** The Builds page, read-only. Answered by main/companion/builds-rpc.ts. */
export type BuildsMethod =
  /** → `WireBuildsProjects`: which projects have the page; the phone offers it for no other. */
  | 'builds.projects'
  /** `{workspaceId}` → `{page: BuildsPage | null}` (shared/builds.ts). */
  | 'builds.get'

export interface WireBuildsProjects {
  ids: string[]
  /** Some projects were never looked at and are now: ask again in a while. */
  looking: boolean
}

/** The person's own apps, opened on the phone. Answered by main/companion/apps-rpc.ts. */
export type AppsMethod =
  /** → `WireAppList` */
  | 'apps.list'
  /** `{id, files: hashes held, data?: rev held}` → `WireAppOpen` */
  | 'apps.open'
  /** `{id}` → `WireAppState`: asked now and then while an app is open. */
  | 'apps.state'
  /** `{id, path?, hash, offset}` → `{body, size}` or `{changed: true}`. Without a path: what the app keeps. */
  | 'apps.piece'
  /** `{id, save, part, of, text}` → `WireAppSaved`. The parts together: `[key, value | null, hash it started from | null][]` */
  | 'apps.save'

export interface WireAppList {
  apps: { id: string; name: string; icon: string; color: string; spaceId: string | null }[]
  /** How many more there are that somebody else made: they open on the Mac only, and are not named. */
  others: number
}
export interface WireAppFile {
  path: string
  type: string
  size: number
  hash: string
  /** base64, when the phone lacks it and it fitted. */
  body?: string
}
export interface WireAppOpen {
  page: string
  files: WireAppFile[]
  /** What the app keeps, as JSON text (key → JSON text), when the phone lacks it and it fitted. */
  data: { rev: string; bytes: number; text?: string }
}
export interface WireAppState {
  page: string
  data: string
  /** The Mac has it, but could not write it to its disk yet. */
  unsaved: boolean
}
export type WireAppSaved =
  /** On the Mac's disk. `was`: its rev just before, so the phone sees whether anything else changed too. */
  | { saved: true; data: string; was: string }
  /** The Mac holds it and could not write it: not saved yet, send it again. */
  | { unsaved: true }
  /** Changed on the Mac since the phone read them. Nothing was written. */
  | { conflict: string[] }
  | { full: true }
  /** The app's page on the Mac did not answer. Nothing was written. */
  | { busy: true }
  | { more: true }
  /** A part is missing: from the start. */
  | { again: true }

export type RpcMethod =
  | AppsMethod
  | BuildsMethod
  | AgentsMethod
  | HistoryMethod
  | ListsMethod
  | PanelsMethod
  | MacSettingsMethod
  | 'tree.list'
  | 'chat.list'
  | 'watch.status'
  | 'watch.message'
  | 'chat.send'
  | 'chat.interrupt'
  | 'chat.loop'
  | 'chat.queueSend'
  | 'chat.cancelQueuedSend'
  /**
   * `{workspaceId, root?, spaceId?}`: a new chat. `spaceId` is the workspace the phone shows, where a chat
   * with no project goes (without it, or a deleted one: the Mac's own). Answers `{chatId, spaceId}`; a Mac
   * from before answers no `spaceId`, and the phone then moves the chat (`chat.moveSpace`).
   */
  | 'chat.create'
  | 'chat.setAgent'
  | 'chat.rename'
  | 'chat.draft'
  | 'chat.pin'
  | 'chat.duplicate'
  | 'conductor.get'
  | 'conductor.routing'
  | 'conductor.autoAllow'
  | 'conductor.selfAnswer'
  | 'project.setLook'
  | 'conductor.agent'
  | 'conductor.enable'
  | 'conductor.removePreview'
  | 'conductor.bulkDelete'
  | 'conductor.remove'
  | 'conductor.restore'
  | 'conductor.messages'
  | 'conductor.send'
  | 'conductor.seen'
  | 'conductor.group'
  | 'conductor.session'
  | 'conductor.memory'
  | 'conductor.rules'
  | 'conductor.merge'
  | 'conductor.overview'
  | 'conductor.image'
  | 'asks.views'
  | 'dictation.cleanup'
  | 'asks.answer'
  | 'today.get'
  | 'today.hand'
  | 'today.ask'
  | 'chat.reorderPinned'
  | 'chat.archive'
  | 'chat.delete'
  | 'approval.answer'
  | 'approval.enroll'
  | 'approval.secure'
  | 'macAsk.open'
  | 'macAsk.answer'
  | 'approval.again'
  | 'approval.card'
  | 'routines.list'
  | 'routines.runNow'
  | 'board.list'
  | 'board.add'
  | 'board.update'
  | 'board.move'
  | 'routines.setEnabled'
  | 'browser.open'
  | 'browser.choices'
  | 'browser.set'
  | 'browser.screenshot'
  | 'browser.nav'
  | 'browser.input'
  | 'sim.screenshot'
  | 'sim.input'
  | 'remote.request'
  | 'remote.code'
  | 'remote.input'
  | 'remote.view'
  | 'remote.end'
  | 'files.list'
  | 'files.read'
  | 'files.chunk'
  | 'files.pdfinfo'
  | 'chat.image'
  | 'chat.upload'
  | 'project.icon'
  | 'background.list'
  | 'background.stop'
  | 'git.branches'
  | 'worktrees.list'
  | 'git.checkout'
  | 'chat.search'
  | 'splits.list'
  | 'accounts.list'
  | 'accounts.pick'
  /** The phone's freeze reports (kind hang | metrickit, id, body JSON), kept on the Mac. */
  | 'diagnostics.report'
  | 'workspace.add'
  | 'workspace.createBrowser'
  | 'workspace.remove'
  | 'workspace.rename'
  | 'chat.move'
  /** The workspaces (Spaces) and the one the Mac shows: `{spaces: WireSpace[], active}`. */
  | 'spaces.list'
  /** `{name}` → the new list and `id`. Does not switch the Mac's window. */
  | 'spaces.create'
  | 'spaces.rename'
  | 'spaces.delete'
  /** `{workspaceId, spaceId}`: file a project under another workspace. Answers `{tree}`. */
  | 'spaces.assign'
  /** `{chatId, spaceId}`: put a chat in another workspace; a project's chat leaves for that one's Chats. */
  | 'chat.moveSpace'
  /** `{chatId, on}`: star or unstar a conversation (Favorites). */
  | 'chat.favorite'
  | 'group.create'
  | 'group.rename'
  | 'group.delete'
  | 'fs.dirs'
  | 'screenshot.take'
  | 'device.presence'
  | 'saved.list'
  | 'saved.add'
  | 'saved.remove'
  | 'prompts.list'
  | 'prompts.get'
  | 'prompts.save'
  | 'prompts.remove'
  | 'prompts.restore'
  | 'prompts.used'
  | 'prompts.examples'
  | 'skills.list'

export type RpcErrorCode = 'bad-params' | 'not-found' | 'gone' | 'unavailable' | 'internal'

export interface ChatDeleteResult {
  deleted: boolean
  /** Its copy holds work that was not kept; ask. `readable: false`: the Mac could not tell, or could
   *  not keep it; `why` says so in words where there is more to say. */
  unkept?: { readable: boolean; repos: string[]; why?: string }
  /** Keep did not go through, in words. The chat and its copy are still there. */
  notKept?: string
  /** Deleted, but its folder stayed (another chat works there, or the Mac could not tell), in words. */
  stays?: string
}

export interface ChatSendParams {
  chatId: string
  text: string
  images?: { mediaType: string; data: string }[]
  /** The image is the screen as it was when this was asked at the dot, not an attachment. */
  glance?: boolean
  /** Client-generated id, echoed in the resulting `user` event for dedupe. */
  localId?: string
  /** Per-chat overrides; a running agent is restarted (resumed) if they differ. */
  model?: string
  permissionMode?: 'bypassPermissions' | 'acceptEdits' | 'plan' | 'ask'
  /**
   * The message this one answers, WhatsApp-style. The Mac turns it into the
   * blockquote the agent reads and records it beside the text, so every device
   * showing this conversation can draw the quote.
   */
  replyTo?: { role: 'user' | 'assistant'; text: string }
}

export interface ApprovalAnswerParams {
  id: string
  approve: boolean
  trustRest?: boolean
  /** The phone ran Face ID (or the passcode) for this answer; needed for a yes to "use your Mac". */
  faceId?: boolean
}

// --- Pairing ---------------------------------------------------------------

/** What the QR encodes (as base64url JSON). */
export interface PairPayload {
  v: number
  /** Human name of the Mac, for the phone's list. */
  name: string
  /** Relay URL, e.g. wss://superagent-relay.superagent-relay.workers.dev */
  relay: string
  /** Machine id — hex of the Mac's Ed25519 public key. */
  m: string
  /** 32-byte per-device secret, base64url. Single use, short-lived. */
  k: string
}

/** The 6-digit code both screens show, derived from the secret and machine id. */
export function pairingCodeFromDigest(digestHex: string): string {
  // First 6 decimal digits of the digest read as a big number — same on both
  // sides, no locale surprises. Callers pass SHA-256(k || m) as hex.
  const n = BigInt('0x' + digestHex.slice(0, 16))
  return (n % 1000000n).toString().padStart(6, '0')
}

/** `browser.screenshot`: what the conversation's browser pane shows right now. */
export interface WireBrowserShot {
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  width: number
  height: number
  /** JPEG, base64. Sized to fit one relay frame; empty when `unchanged`. */
  jpeg: string
  /**
   * Which frame this is. The phone sends it back as `have` with its next
   * request, and is spared the bytes while the page is still.
   */
  digest?: string
  /** The frame the phone said it holds is this one, so it was not sent again. */
  unchanged?: boolean
  /** As on WireBrowser. */
  app?: string
}

/**
 * `browser.input`: the phone using the page it mirrors, as you would at the
 * Mac. Points are fractions of the last picture the phone was sent (0,0 its
 * top left, 1,1 its bottom right), so the phone needs to know nothing about
 * the Mac's screen; the Mac maps them onto the pane as it is now.
 *
 * Added in 2.1. A Mac from before answers `bad-params` ("unknown method").
 */
export interface BrowserInputParams {
  chatId: string
  action: BrowserInputAction
}

export type BrowserInputButton = 'left' | 'right'

/** The keys the phone can press, besides typing text. */
export const BROWSER_INPUT_KEYS = [
  'Enter',
  'Backspace',
  'Delete',
  'Tab',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown'
] as const
export type BrowserInputKey = (typeof BROWSER_INPUT_KEYS)[number]

export type BrowserInputAction =
  /** The pointer moves there (hover; with a button held, a drag). */
  | { type: 'move'; x: number; y: number }
  /**
   * Press and let go there: a tap, or the trackpad's click. `count` is this
   * press's click count, as a mouse reports it: a double-click is a click with
   * 1, then one with 2.
   */
  | { type: 'click'; x: number; y: number; button?: BrowserInputButton; count?: number }
  /** A button goes down there and stays down until `up`: selecting, dragging. */
  | { type: 'down'; x: number; y: number; button?: BrowserInputButton }
  | { type: 'up'; x: number; y: number; button?: BrowserInputButton }
  /**
   * The wheel, with the pointer at x,y. dx/dy is how far the finger moved, as
   * a fraction of the picture's width and height: the page moves with the
   * finger, as it does under a finger on a phone (dy > 0 shows what is above).
   */
  | { type: 'scroll'; x: number; y: number; dx: number; dy: number }
  /** Typed into whatever has focus on the page. */
  | { type: 'text'; text: string }
  | { type: 'key'; key: BrowserInputKey; shift?: boolean }

// --- Remote control (2.2) ---------------------------------------------------
//
// The phone as this Mac's screen, trackpad and keyboard. OFF unless switched on
// at the Mac. Every session is allowed at the Mac, by someone at the Mac:
//
//   1. phone → `remote.request`  (the phone has asked for Face ID first)
//   2. the Mac shows a native dialog: "Allow your iPhone to control this Mac?"
//      [Don't allow] [Allow]. Only a click there goes on; nothing on the phone
//      can answer it. State: 'asking'.
//   3. then a second dialog shows a six-digit code. State: 'code'. The phone
//      sends `remote.code` with what was read off the Mac's screen. Three wrong
//      tries burn the request.
//   4. the session starts: an always-on-top banner on the Mac, the stream of
//      `screen` frames, and `remote.input` accepted. State: 'active'.
//
// It ends at once on ⌥Esc or the banner's Stop, and on its own when the phone
// goes, after ten minutes without input, when the Mac sleeps or locks, or when
// the switch is turned off. A new session needs steps 1-3 again.
//
// A Mac from before answers `bad-params` ("unknown method") to all of these.

export type RemoteEndReason =
  | 'stopped-at-mac'
  | 'stopped-on-phone'
  | 'hotkey'
  | 'phone-left'
  | 'phone-silent'
  | 'idle'
  | 'too-long'
  | 'slept'
  | 'locked'
  | 'turned-off'
  | 'display-gone'
  | 'banner-lost'
  | 'permissions'
  | 'no-stop-key'

export type RemoteRefusedReason = 'denied' | 'expired' | 'wrong-code' | 'cancelled'

/** Why the stream is paused: the Mac never sends pixels, and refuses input, while it is. */
export type RemotePause = 'secret' | 'lock' | 'unknown'

export interface WireRemote {
  /** The Mac has Remote control switched on and ready. False: nothing below applies. */
  available: boolean
  state: 'idle' | 'asking' | 'code' | 'active'
  /** The session this phone has, when `active`. */
  display?: { name: string; width: number; height: number }
  /** Set while the stream is paused (password manager, Keychain, lock screen in front). */
  paused?: RemotePause | null
  /** The app the Mac stopped for, when it is a named one ("1Password"). */
  pausedBy?: string
  /** In 'code': how many wrong codes are left. */
  triesLeft?: number
  /** When the last session ended, or the last request was turned down, and why. */
  ended?: RemoteEndReason | RemoteRefusedReason | null
  /** Why it is not available, in words, when `available` is false and the Mac can say. */
  note?: string
}

/**
 * A piece of the Mac's screen. The picture is `w`×`h` pixels (the whole shared
 * display, shrunk); `jpeg` covers the rectangle x,y,rw,rh of it. A key frame is
 * the whole picture (0,0,w,h) and stands on its own; any other frame is drawn
 * over the last picture the phone holds. `cursor` is where the Mac's pointer
 * is, 0..1 across and down, null when it is on another display. A frame with no
 * `jpeg` only moves the cursor.
 */
export interface WireScreenFrame {
  seq: number
  w: number
  h: number
  x: number
  y: number
  rw: number
  rh: number
  key: boolean
  jpeg: string
  cursor: { x: number; y: number } | null
}

/** `remote.request`: ask to start. The result is a WireRemote ('asking'). */
export type RemoteRequestParams = Record<string, never>
/** `remote.code`: what the Mac's second dialog showed. */
export interface RemoteCodeParams {
  code: string
}
export type RemoteInputButton = 'left' | 'right'
export type RemoteInputMod = 'cmd' | 'shift' | 'opt' | 'ctrl' | 'fn'
/**
 * Points are fractions of the picture (0,0 top left, 1,1 bottom right). They
 * are applied in the order given, and a batch stops at the first one refused.
 */
export type RemoteInputAction =
  | { type: 'move'; x: number; y: number }
  | { type: 'click'; x: number; y: number; button?: RemoteInputButton; count?: number }
  | { type: 'down'; x: number; y: number; button?: RemoteInputButton }
  | { type: 'up'; x: number; y: number; button?: RemoteInputButton }
  | { type: 'drag'; x: number; y: number; toX: number; toY: number }
  | { type: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string; mods?: RemoteInputMod[] }
export interface RemoteInputParams {
  actions: RemoteInputAction[]
}
/** `remote.view`: how the phone wants the stream, and "I am still here" (send it every few seconds). */
export interface RemoteViewParams {
  /** False while the phone is not showing the screen: the Mac stops capturing. */
  visible?: boolean
  /** The widest picture the phone can use, in pixels. */
  maxWidth?: number
  /** Send a whole picture next (the phone lost its place). */
  key?: boolean
}

/** `files.read`: a project file, in whichever form the phone can show. */
export type WireFileContent =
  | { kind: 'text'; path: string; size: number; text: string; truncated: boolean }
  | { kind: 'image'; path: string; size: number; mediaType: string; data: string }
  /**
   * A PDF: the phone renders it itself with PDFKit, so it wants the bytes, not
   * pictures of pages — that keeps the text selectable and searchable. The
   * relay caps a frame at 1 MB, so the bytes come in `chunks` pulls of
   * `files.chunk` instead of riding along here.
   */
  | { kind: 'pdf'; path: string; size: number; chunks: number }
  | { kind: 'binary'; path: string; size: number }

/**
 * `chat.image`: the thumbnail for one picture on one message. The bytes of an
 * attachment never enter the event log, so a device that did not send the
 * message asks the Mac for them when it comes to draw it.
 */
export interface WireImage {
  messageId: string
  index: number
  mediaType: string
  data: string
}

/**
 * `chat.upload`: one slice of a file the phone is sending the agent, base64.
 * The Mac assembles the slices and answers the last one with the absolute
 * path it wrote — which the phone then hands to the agent as text, the same
 * way the desktop hands over its own attachments.
 */
export interface WireUploadResult {
  /** Set on the final slice, once the file is whole. */
  path?: string
}

export interface WireBackgroundTask {
  chatId: string
  toolUseId: string
  command: string
  description?: string
  startedAt: number
  output?: string
  manual?: boolean
}

/**
 * `files.pdfinfo`: what a chat card for a PDF shows before anything is opened.
 * `invalid` is a file named .pdf that is not one; `locked` needs a password the
 * phone cannot give; `too-big` is past what `files.chunk` will carry.
 */
export interface WirePdfInfo {
  path: string
  size: number
  state: 'ok' | 'invalid' | 'locked' | 'too-big'
  pages?: number
  /** Modified time, ms: what a phone keys its cached copy on. */
  mtime: number
  /** First page, JPEG, base64. */
  thumb?: string
}

/** `files.chunk`: one slice of a file's bytes, base64, indexed from 0. */
export interface WireFileChunk {
  path: string
  index: number
  chunks: number
  data: string
}

/** Bytes per `files.chunk` pull, before base64. Sized so a chunk plus its JSON
 *  envelope stays under the relay's 1 MB frame ceiling. */
export const FILE_CHUNK_BYTES = 480_000

/** The largest file the phone will pull in chunks; past this it just gets a size. */
export const FILE_CHUNK_MAX_BYTES = 25 * 1024 * 1024

export interface WireBranch {
  name: string
  current: boolean
  worktree: string | null
}

/** `chat.search`: one matching message, newest first. */
export interface WireSearchHit {
  chatId: string
  workspaceId: string
  title: string | null
  ts: number
  role: 'user' | 'assistant'
  snippet: string
}

/**
 * Which browser a conversation's agent drives, and what it could drive: the
 * built-in pane, or one of the Mac's own browsers (Brave, Chrome, Edge) with
 * the sign-ins kept there. `browsers` is empty for a conversation that has no
 * choice (the Computer's own chat always uses the built-in one).
 */
/**
 * The subscriptions each agent can run on, with how much of each allowance is
 * used (Settings → Agents on the Mac). `current` is the account the chat named
 * in the request is on, when one was named.
 */
export interface WireAccount {
  id: string
  provider: 'claude' | 'codex' | 'antigravity'
  name: string
  /** 'config' is a Claude account signed in fully in a config folder of its own. */
  kind: 'login' | 'token' | 'home' | 'config' | 'apikey'
  detail: string
  /** Epoch ms the account is out until, if it is. */
  limitedUntil: number | null
  needsAuth: string | null
  usage: {
    windows: { label: string; percent: number; resetsAt: number | null; model?: string }[]
    at: number
  } | null
  /** New chats of this agent start on it (absent from a Mac older than 2.1.0-beta.27). */
  isDefault?: boolean
}

export interface WireAccounts {
  claude: WireAccount[]
  codex: WireAccount[]
  antigravity: WireAccount[]
  /**
   * The account the chat asked about is on; with no chat, the one a new chat
   * would start on (null from a Mac older than 2.1.0-beta.20).
   */
  current: string | null
}

export interface WireBrowserChoices {
  current: string
  browsers: { id: string; name: string }[]
}
