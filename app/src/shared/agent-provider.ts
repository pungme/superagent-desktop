/**
 * Which coding agent is behind a chat.
 *
 * Superagent ships no AI of its own — it drives a CLI the user already pays for.
 * Claude Code was the first; Codex is the second; Antigravity (Google's `agy`)
 * is the third. A provider is picked per chat (with a global default) because a
 * conversation's transcript belongs to one backend's session: the id in
 * `chats.claudeSessionId` is a Claude session id, a Codex thread id or an
 * Antigravity conversation id depending on this field, and none can resume
 * another's.
 */

export type AgentProvider = 'claude' | 'codex' | 'antigravity'

export const AGENT_PROVIDERS: AgentProvider[] = ['claude', 'codex', 'antigravity']

export const DEFAULT_PROVIDER: AgentProvider = 'claude'

/** What to call each one in the UI, and to the agent itself in a recap. */
export const PROVIDER_LABEL: Record<AgentProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

/** The full product name, for onboarding and settings. */
export const PROVIDER_PRODUCT: Record<AgentProvider, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

/** The binary each provider is driven through. */
export const PROVIDER_BINARY: Record<AgentProvider, string> = {
  claude: 'claude',
  codex: 'codex',
  antigravity: 'agy'
}

/**
 * The model names Claude Code answers to, and the ones Antigravity does.
 * Anything that is neither belongs to Codex.
 *
 * A model is only meaningful to the agent that offers it: `opus` means nothing
 * to Codex, and `gpt-5-codex` means nothing to Claude Code. Passing one to the
 * other is not a bad setting, it is a CLI that refuses to start — which is how
 * a conversation on the wrong agent goes silent.
 */
// `auto` is Superagent's own (shared/auto-model.ts): main turns it into one of these before a start.
// Full ids too (claude-fable-5-1[1m]): the CLI's own picker hands some out.
const CLAUDE_MODELS = /^(default|auto|opus|sonnet|haiku|fable|mythos|claude-[\w.-]+)(\[[^\]]+\])?$/i
// `agy models` slugs: gemini-3.8-flash-high, gpt-oss-120b-medium — and Anthropic
// models it resells under versioned ids (claude-sonnet-4-6), which is why a
// `claude-…` id is not proof of Claude Code. Its bare aliases (`opus`) are.
const ANTIGRAVITY_MODELS = /^(gemini-|gpt-oss-|claude-(opus|sonnet|haiku)-\d)[\w.-]*$/i

/**
 * The model a chat starts on when no window decides: the one asked for, else the
 * chat's own, else the app default — but only one the agent can run. A chat moved
 * from Claude to Codex still has "opus" saved; handing that on failed the start.
 */
export function startModel(
  provider: AgentProvider,
  asked: string | undefined,
  chatModel: string | undefined,
  appDefault: string | undefined
): string | undefined {
  // Explicit Default is provider-local; it must not fall through to a global pick.
  if (asked === 'default' || (!asked && chatModel === 'default'))
    return provider === 'claude' ? 'default' : undefined
  if (asked) return modelBelongsTo(asked, provider) ? asked : undefined
  for (const m of [chatModel, appDefault]) if (m && modelBelongsTo(m, provider)) return m
  return undefined
}

export function modelBelongsTo(model: string | undefined, provider: AgentProvider): boolean {
  if (!model) return true
  const id = model.trim()
  // Apple's models (shared/apple-chat.ts) run beside any agent: the chat talks to native/fm.
  if (id === 'apple:on-device' || id === 'apple:pcc') return true
  if (provider === 'antigravity') return ANTIGRAVITY_MODELS.test(id)
  if (provider === 'claude') return CLAUDE_MODELS.test(id)
  if (provider === 'codex') return !CLAUDE_MODELS.test(id) && !ANTIGRAVITY_MODELS.test(id)
  return false // A new backend must define its model policy before accepting a model.
}

/** Every backend exposes these product-level modes. Codex translates each one
 * into its sandbox and approval-policy pair when the session starts; Antigravity
 * into its `--mode` flag plus a tool-approval hook. */
const PRODUCT_MODES = new Set(['bypassPermissions', 'acceptEdits', 'plan', 'ask'])

export function modeBelongsTo(mode: string | undefined, _provider: AgentProvider): boolean {
  if (!mode) return true
  return PRODUCT_MODES.has(mode)
}

/** Narrow an unknown (IPC payload, localStorage string, sqlite column) to a provider. */
export function toProvider(value: unknown): AgentProvider {
  return value === 'codex' || value === 'antigravity' ? value : 'claude'
}


/** Final CLI boundary: resolve only against this provider's own model catalog.
 * Claude's reserved `default` is supported even before its catalog is cached.
 * Other backends must obtain a catalog before they can resume or compact.
 */
export function resolveProviderModel(
  provider: AgentProvider,
  requested: string | null | undefined,
  models: readonly { id: string; isDefault?: boolean }[],
  preferredDefault?: string
): string {
  const available = models.filter((m) => !m.id.startsWith('apple:'))
    .map((m) => ({ ...m, id: m.id || (provider === 'claude' ? 'default' : '') }))
    .filter((m) => !!m.id)
  const explicit = requested && requested !== 'default' && available.find((m) => m.id === requested)
  if (explicit) return explicit.id
  if (provider === 'claude') return 'default'
  const fallback = available.find((m) => m.id === preferredDefault) ?? available.find((m) => m.isDefault) ?? available[0]
  if (fallback) return fallback.id
  throw new Error(`Could not select an available ${PROVIDER_LABEL[provider]} model. Waiting for the provider model list; your conversation is preserved.`)
}
