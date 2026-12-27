import { randomUUID } from 'crypto'
import { appleAsk } from '../apple-model'
import { agentLog } from '../agent-log'
import {
  APPLE_LABEL,
  appleChatInstructions,
  appleChatPrompt,
  appleKindOf,
  snapshotDelta,
  type AppleTurn
} from '../../shared/apple-chat'
import type { AppleModelKind } from '../../shared/apple-model'
import type { AgentBackend, AgentImage, AgentStartOptions, SessionHost } from '../agent-backend'

/**
 * The Apple backend: a chat whose model is Apple's own (shared/apple-chat.ts). No process of its
 * own and no CLI: each message is one request to native/fm through main/apple-model.ts, streamed
 * back as the same stream-json events the other backends emit (system/init, text deltas, the
 * assistant message, result), so the chat, transcript and phone need nothing new.
 *
 * What it remembers is the conversation in this app run, keyed by its session id, so a respawn
 * (a model pick, a mode change) resumes it; after a restart the app's recap carries the chat on
 * (`resumeLost`). Imports nothing from claude/, codex/ or antigravity/.
 */

const histories = new Map<string, AppleTurn[]>()

export function startAppleSession(opts: AgentStartOptions, host: SessionHost): void {
  const kind: AppleModelKind = appleKindOf(opts.model) ?? 'on-device'
  const known = opts.resumeSessionId ? histories.get(opts.resumeSessionId) : undefined
  const sessionId = known ? (opts.resumeSessionId as string) : randomUUID()
  const history: AppleTurn[] = known ?? []
  histories.set(sessionId, history)
  let current: AbortController | null = null
  let ended = false

  const emit = (e: Record<string, unknown>): void => {
    if (!ended) host.event(e)
  }

  const finish = (code: number, reason?: string): void => {
    if (ended) return
    current?.abort()
    ended = true
    host.exit(code, reason)
  }

  const turn = async (text: string, images: AgentImage[]): Promise<void> => {
    const ac = new AbortController()
    current = ac
    let shown = ''
    let started = false
    let error: { code: string; message: string } | null = null
    const prompt = appleChatPrompt(history, text, kind)
    const answer = await appleAsk(prompt, {
      instructions: appleChatInstructions(kind),
      model: kind,
      maxTokens: kind === 'pcc' ? 4000 : 1200,
      temperature: 0.4,
      timeoutMs: 180_000,
      signal: ac.signal,
      onError: (code, message) => (error = { code, message }),
      onText: (snap) => {
        const delta = snapshotDelta(shown, snap)
        if (!delta) return
        if (!started) {
          started = true
          emit({
            type: 'stream_event',
            event: { type: 'content_block_start', content_block: { type: 'text', text: '' } }
          })
        }
        shown += delta
        emit({
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: delta } }
        })
      }
    })
    if (current === ac) current = null
    if (started) emit({ type: 'stream_event', event: { type: 'content_block_stop' } })
    if (ac.signal.aborted) {
      emit({ type: 'result', subtype: 'error_during_execution', is_error: false, result: 'interrupted' })
      return
    }
    if (!answer) {
      emit({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        result: failureLine(kind, error)
      })
      return
    }
    agentLog(
      'apple-answer',
      sessionId,
      `asked=${kind} model=${answer.model} firstMs=${Math.round(answer.firstMs)} ms=${Math.round(answer.ms)}${answer.fallback ? ` fallback=${answer.fallback}` : ''}`
    )
    let reply = answer.text.trim()
    if (images.length) reply += "\n\n_Apple's model in this chat reads text only: the picture was not seen._"
    if (kind === 'pcc' && answer.model === 'on-device')
      reply += `\n\n_Answered on this Mac: Private Cloud Compute was not available (${answer.fallback ?? 'no reason given'})._`
    history.push({ role: 'person', text }, { role: 'assistant', text: answer.text.trim() })
    emit({ type: 'assistant', message: { role: 'assistant', model: opts.model, content: [{ type: 'text', text: reply }] } })
    emit({ type: 'result', subtype: 'success', is_error: false, result: reply, total_cost_usd: 0 })
  }

  const backend: AgentBackend = {
    send(text, images) {
      if (ended) return false
      void turn(text, images)
      return true
    },
    interrupt() {
      current?.abort()
    },
    async hardInterrupt() {
      current?.abort()
      return true
    },
    kill() {
      finish(0)
    },
    get writable() {
      return !ended
    }
  }

  host.ready(backend)
  if (opts.resumeSessionId && !known) host.resumeLost()
  emit({
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    model: opts.model,
    cwd: opts.cwd,
    tools: [],
    permission_mode: opts.permissionMode ?? 'default'
  })
}

function failureLine(kind: AppleModelKind, error: { code: string; message: string } | null): string {
  const name = APPLE_LABEL[kind]
  switch (error?.code) {
    case 'guardrail':
      return `${name} declined to answer that.`
    case 'context':
      return `The conversation is longer than ${name} can read. Start a new chat or pick a larger model.`
    case 'quota':
      return `${name} is out of its allowance for now.`
    case 'timeout':
      return `${name} did not answer in time.`
    case 'unavailable':
      return `${name} is not available on this Mac right now (${error.message}).`
    default:
      return `${name} could not answer${error?.message ? ` (${error.message.slice(0, 200)})` : ''}.`
  }
}
