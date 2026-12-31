import type { AgentProvider } from '../shared/agent-provider'

/**
 * The seam between "a chat is running" and "this particular CLI is running it".
 *
 * Nothing in this file knows about a flag, a wire format or a process. Each
 * backend lives entirely in its own directory — `claude/` drives a long-lived
 * `claude` process reading stream-json on stdin, `codex/` drives a `codex
 * app-server` over JSON-RPC, `antigravity/` drives an `agy` process reading its
 * own stream-json — and none imports another. `agent.ts` above
 * them owns only what is genuinely shared: the session registry, which window
 * owns a session, the recap for a session that lost its memory, and the event
 * bus the renderer, the phone and the transcript all read.
 *
 * The practical rule this encodes: adding, changing or breaking a backend must
 * not be able to reach the other one. A Codex bug cannot regress Claude Code,
 * because no Codex code runs on a Claude chat's path.
 */

export interface AgentImage {
  mediaType: string
  data: string // base64
}

export interface AgentStartOptions {
  /** Claude: compact on its own near this many tokens (a Conductor; shared/tidy.ts). */
  compactWindow?: number
  /**
   * Which agent CLI runs this chat. Absent means Claude — which is what every
   * chat written before there was a second backend was.
   */
  provider?: AgentProvider
  cwd?: string
  workspaceId?: string
  /** The conversation this session belongs to — stamped onto board cards. */
  chatId?: string
  mcpConfigPath?: string
  /** Resume a prior conversation by session id (so history/context persists). */
  resumeSessionId?: string | null
  /** Browser-first workspace: steer the agent to drive the visible browser. */
  browserProject?: boolean
  /**
   * How much the agent may do without asking. Superagent's four names; each
   * backend translates them into its own vocabulary (Claude's permission modes,
   * Codex's approval policy plus sandbox).
   */
  permissionMode?: 'bypassPermissions' | 'acceptEdits' | 'plan' | 'ask'
  /** Model to run on; '' / undefined = whatever the account defaults to. */
  model?: string
  /** Somebody else's app is in this conversation: set by startAgent alone (claude/session.ts). */
  confined?: 'app' | 'chat'
}

/** What a chat needs from whichever CLI is behind it. */
export interface AgentBackend {
  /**
   * Deliver a user message. `imagePaths` are the on-disk copies of `images`
   * (the caller saves them either way), for a backend that prefers file paths
   * to inline base64. False if the session is no longer accepting messages.
   * `news`: a notice of Superagent's, which gets no line of its own when it fails.
   * `own`: Superagent's own /compact, never sent again when it fails (model-recovery.ts).
   */
  send(text: string, images: AgentImage[], imagePaths: string[], uuid?: string, own?: boolean, news?: boolean): boolean
  /** Take back a message sent with this `uuid`. True: the agent never read it, and never will. Claude only. */
  takeBack?(uuid: string): Promise<boolean>
  /**
   * A question to the running conversation, answered beside its turn and kept out of it: no tools, nothing
   * in the turn changes (the CLI's /btw). Null: no answer in time. Held back during a compaction. Claude only.
   */
  sideQuestion?(question: string, history: { question: string; response: string }[]): Promise<string | null>
  /** Ask the current generation to stop, keeping the session and its context. */
  interrupt(): void
  /**
   * Stop even mid-tool-call — a message sent during a 15-minute deploy must not
   * wait for the deploy. Resolves true once the session has genuinely ended.
   */
  hardInterrupt(): Promise<boolean>
  /** End the session for good. */
  kill(): void
  /** Stop the entire process tree; true only once it is gone. Recovery waits for this. */
  killAndWait?(): Promise<boolean>
  /**
   * Have the agent dial one MCP server again (a claude.ai connector just
   * connected), so the running session can use it. Claude only.
   */
  reconnectMcp?(serverName: string): boolean
  /**
   * Switch the running session's model without a restart (the CLI's `set_model`;
   * null = its default). Claude only. Used to hold a session on the model it fell
   * back to (shared/model-fallback.ts `pinAfterFallback`).
   */
  setModel?(model: string | null): boolean
  /**
   * Move the running step (a shell command, a sub-agent) to the background: it runs on, and the agent
   * reads what waits now. False when that step cannot move. Claude only (its Ctrl+B).
   */
  backgroundStep?(toolUseId: string): Promise<boolean>
  /**
   * End the running step and the turn it is in, and nothing else: the process and its background work
   * live on, and what waited unread is dropped here (the caller sends it again as one message). False:
   * this CLI cannot promise that, and nothing was ended. Claude only.
   */
  endStep?(): Promise<boolean>
  readonly writable: boolean
  /** Its last process would not end, so nothing is started beside it: a message goes to `keep`, not `send`. */
  readonly blocked?: boolean
  /** Recovery gave up for now with messages of the person still unanswered. */
  readonly kept?: boolean
  /** Keep a message until the old process is gone. */
  keep?(text: string, images: AgentImage[], imagePaths: string[], uuid?: string, news?: boolean): boolean
  /** This session ends while it keeps messages: they are the caller's now, for the next one. */
  takeKept?(): { text: string; images: AgentImage[]; paths: string[] }[]
  /**
   * The agent's own process, for the stuck-step watch (stuck-step.ts): what a
   * step runs is under it. Undefined while there is none.
   */
  readonly pid?: number
}

/**
 * How a backend talks back. It is handed one of these and calls it; it never
 * touches the session registry, the bus or a WebContents itself.
 */
export interface SessionHost {
  /** The live backend, as soon as it exists. Called once per session. */
  ready(backend: AgentBackend): void
  /** One stream-json event. Backends that speak another dialect translate first. */
  event(event: Record<string, unknown>): void
  stderr(text: string): void
  /** The session is over. `reason` is the one human line worth showing, if any. */
  exit(code: number, reason?: string): void
  /**
   * The recorded session could not be resumed and a fresh one is starting in its
   * place — so the conversation on screen has an agent behind it that remembers
   * none of it, and the next message needs a recap.
   */
  resumeLost(): void
  /** Right after that: how the first message that waits reads in the conversation it starts. */
  startsOver?(first: string): string
  /**
   * The CLI said its account is out of allowance, `until` epoch ms if it said
   * when (null otherwise). The host decides whether the chat moves accounts.
   */
  limit(limit: import('./accounts').Limit): void
  /** How much of the account's allowance is used, when the CLI says (usage.ts). */
  usage?(usage: import('./usage').Usage): void
}

/** Everything a backend is given beyond the user's own options. */
export interface SessionContext {
  /** Path to the MCP config file naming Superagent's own tool server. */
  mcpConfigPath?: string
  /**
   * Env additions that make the CLI run as the account this chat is on — a
   * Claude token, a Codex home. Empty for the CLI's own login. See accounts.ts.
   */
  env?: Record<string, string>
  /** The account the chat runs on (a model's used-up allowance is per account). */
  accountId?: string
}

/**
 * The second thing a backend implements: a routine run.
 *
 * A routine is headless and unattended — no streaming, no approvals, no
 * steering — so it does not need a session at all. Each backend runs one turn to
 * completion however it likes and reports the same outcome.
 */
export interface RoutineRunOptions {
  prompt: string
  /** Appended to the system prompt: how to behave with nobody watching. */
  systemPrompt: string
  cwd: string
  /** The offscreen browser pane this run drives; also the MCP scope id. */
  paneId: string
  /** Config file naming Superagent's tool server, for backends that take a file. */
  mcpConfigPath: string
  /** Same server as a URL, for backends that take it inline. */
  mcpUrl: string
  maxTurns: number
  timeoutMs: number
  /** Called as steps arrive, so the run viewer updates live rather than at the end. */
  onSteps: (steps: RoutineStep[]) => void
  /** The account this run is on: env additions (config dir, token, Codex home). */
  accountEnv?: Record<string, string>
  /**
   * Continue a run a usage limit cut off: the agent's own conversation to resume, and the
   * short carry-on sent in place of the prompt.
   */
  resume?: { sessionId: string; carryOn: string }
}

/** One entry in a routine run's transcript. */
export type RoutineStep =
  | { kind: 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; input?: string }

export interface RoutineOutcome {
  ok: boolean
  summary: string
  steps: RoutineStep[]
  tokens: number
  /** The usage limit that ended the run, when one did (the scheduler switches account). */
  limit?: { until: number | null; window?: string; model?: string } | null
  /** The agent's own conversation id, so the run can be resumed on another account. */
  sessionId?: string | null
}
