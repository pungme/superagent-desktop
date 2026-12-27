/**
 * The Conductor's `conductor_set_model`: put agents (or the app's default) on a model, exactly as
 * a pick in the agent's header does. Same storage (`chats.model`, '' Default = null), same effect
 * (the agent restarts on the same conversation: now when idle, after its turn when one runs).
 * No Electron here: the tool hands in the store, the agent and the model lists.
 */
import type { AgentProvider } from '../shared/agent-provider'
import { pickLabel, resolveModel, type PickableModel } from '../shared/model-pick'

export interface ModelSetDeps {
  providerOf: (chatId: string) => AgentProvider
  /** The picker's list for that agent ('' = Default first), or null when it cannot be had. */
  modelsFor: (provider: AgentProvider) => Promise<PickableModel[] | null>
  getChatModel: (chatId: string) => string | null
  setChatModel: (chatId: string, model: string | null) => void
  busy: (chatId: string) => boolean
  apply: (chatId: string, model: string, busy: boolean) => 'restarted' | 'after-turn' | 'next-start'
}

export type ModelSetResult =
  | { ok: true; label: string; id: string; how: 'same' | 'restarted' | 'after-turn' | 'next-start' }
  | { ok: false; error: string }

const AGENT_NAME: Record<AgentProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

/** The picker's fallback while the CLI cannot answer (the same families EasyChat's MODEL_OPTIONS names). */
export const CLAUDE_FALLBACK: PickableModel[] = [
  { id: '', label: 'Default', hint: '' },
  { id: 'opus[1m]', label: 'Opus', hint: '1M context' },
  { id: 'fable', label: 'Fable', hint: '' },
  { id: 'sonnet', label: 'Sonnet', hint: '' },
  { id: 'haiku', label: 'Haiku', hint: '' }
]

export async function setAgentModel(
  chatId: string,
  wanted: string,
  deps: ModelSetDeps
): Promise<ModelSetResult> {
  const provider = deps.providerOf(chatId)
  const listed = await deps.modelsFor(provider)
  const list = listed?.length ? listed : [{ id: '', label: 'Default', hint: '' }]
  if (!listed?.length && !resolveModel(wanted, list).ok)
    return {
      ok: false,
      error: `${AGENT_NAME[provider]} has not said which models it offers yet (it lists them once a session of it has started); only "default" can be set now.`
    }
  const r = resolveModel(wanted, list)
  if (!r.ok)
    return {
      ok: false,
      error: `${r.error} ${AGENT_NAME[provider]} offers: ${r.valid.join(', ')}.`
    }
  const before = deps.getChatModel(chatId) ?? ''
  if (before === r.id) return { ok: true, label: r.label, id: r.id, how: 'same' }
  deps.setChatModel(chatId, r.id || null)
  const how = deps.apply(chatId, r.id, deps.busy(chatId))
  return { ok: true, label: r.label, id: r.id, how }
}

/** The app's default for chats that never picked a model: resolved against Claude's list. */
export async function resolveDefaultModel(
  wanted: string,
  modelsFor: ModelSetDeps['modelsFor']
): Promise<{ ok: true; id: string; label: string } | { ok: false; error: string }> {
  const list = (await modelsFor('claude')) ?? CLAUDE_FALLBACK
  const r = resolveModel(wanted, list)
  if (!r.ok) return { ok: false, error: `${r.error} Claude offers: ${list.map(pickLabel).join(', ')}.` }
  return { ok: true, id: r.id, label: r.label }
}

/** One line for the tool's answer. */
export function modelSetLine(name: string, r: ModelSetResult): string {
  if (!r.ok) return `${name}: ${r.error}`
  switch (r.how) {
    case 'same':
      return `${name} is already on ${r.label}.`
    case 'restarted':
      return `${name} is on ${r.label} now (restarted on the same conversation; its header picker shows it).`
    case 'after-turn':
      return `${name} switches to ${r.label} when its running turn ends (it is never cut off); its header picker shows it already.`
    case 'next-start':
      return `${name} is set to ${r.label}; its next turn runs on it.`
  }
}
