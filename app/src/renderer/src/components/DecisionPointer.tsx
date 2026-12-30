import { createContext, useContext, useEffect, useState } from 'react'
import { useAskView } from '../lib/ask-views'
import { decide, useDecisions, watchDecisions } from '../lib/decisions-store'
import { humanApproval, type ConductorSession } from '../../../shared/conductor'
import { settledLine } from '../../../shared/ask-link'
import { isKeyTool, type Decision } from '../../../shared/decisions'
import type { ChoiceSpec } from './assistantSegments'
import { Check, Chevron, agentLabel } from './DecisionCard'
import './decision-card.css'

/**
 * Where a decision is not made: the agent's own chat and its card in the list only say that one waits, and
 * lead to the one card above the Conductor's message box (DecisionCard.tsx).
 */

/** What the agent waits for, in a few words. */
export function waitsFor(s: Pick<ConductorSession, 'approval' | 'ask'>): string {
  const a = s.approval
  if (a) {
    if (isKeyTool(a.toolName) || !a.toolName) {
      const first = a.preview.split('\n')[0].replace(/ in:$/, '')
      if (/^Use the key/.test(first)) return `To ${first.replace(/^Use/, 'use')}`
      if (/^Sign/.test(first)) return `To ${first.replace(/^Sign/, 'sign')}`
    }
    return humanApproval(a.preview, a.toolName, a.root).line.replace(/^Wants to/, 'To')
  }
  const q = (s.ask?.question ?? '').replace(/\s+/g, ' ').trim()
  return q || (s.ask?.options ?? []).map((o) => o.label).join(' / ')
}

/** Is this chat an agent of a Conductor, and what of its waits: null for every other chat. */
export function useAgentDecision(
  workspaceId: string,
  chatId: string,
  on: boolean
): {
  agent: boolean
  mine?: Decision
  onScreen: boolean
  /** The requests of this agent the card has. */
  listed: string[]
} {
  useEffect(() => (on ? watchDecisions(workspaceId) : undefined), [workspaceId, on])
  const { feed, walk } = useDecisions(workspaceId)
  const id = walk.round.find((x) => walk.items[x].chatId === chatId && !walk.done[x])
  return {
    agent: !!feed?.agents.includes(chatId),
    ...(id ? { mine: walk.items[id] } : {}),
    listed: (feed?.open ?? []).flatMap((s) => (s.chatId === chatId && s.approval ? [s.approval.requestId] : [])),
    onScreen: walk.mode === 'card' && walk.cur === id
  }
}

/**
 * Which of these requests of a chat are answered in the one card and not here. One that the card's list never
 * got shows here after a moment, so it can always be answered.
 */
export function useInCard(ids: string[], listed: string[]): (id: string) => boolean {
  const [late, setLate] = useState<string[]>([])
  const key = ids.join(' ')
  useEffect(() => {
    if (!key) return
    const t = setTimeout(() => setLate(key.split(' ')), 2000)
    return () => clearTimeout(t)
  }, [key])
  return (id) => ids.includes(id) && (listed.includes(id) || !late.includes(id))
}

export function DecisionPointer({
  workspaceId,
  d,
  docked,
  onScreen
}: {
  workspaceId: string
  d: Decision
  /** Beside the Conductor: its card is on screen to the left. */
  docked: boolean
  onScreen: boolean
}): React.JSX.Element {
  return (
    <div className="dec-pointer" data-testid="decision-pointer">
      <span className="dec-dot" aria-hidden />
      <span className="dec-pointer-w">
        <b>Waiting for your decision</b>
        <span>{waitsFor(d)}</span>
      </span>
      <button
        onClick={() => decide(workspaceId, d.chatId, docked ? undefined : agentLabel(d))}
        data-testid="decision-pointer-go"
      >
        {docked && <Chevron to="left" />}
        {docked && onScreen ? 'Show' : 'Decide'}
        {!docked && <Chevron to="right" />}
      </button>
    </div>
  )
}

/** The chat a message is drawn in: the Conductor's own, or an agent of it. Null anywhere else. */
export const DecisionPlace = createContext<{ in: 'main' | 'agent'; workspaceId: string } | null>(null)

/**
 * An ask block in a message of a Conductor's chat or of its agent's. While it is open it is asked in the card
 * and nowhere else; in the Conductor's chat what was chosen stands here in one line. Undefined: draw it as
 * ever (any other chat, and an agent's settled question).
 */
export function useMovedAsk(
  chatId: string | undefined,
  at: number | null,
  spec: ChoiceSpec,
  /** The message says nothing besides the question. */
  bare: boolean
): React.JSX.Element | null | undefined {
  const place = useContext(DecisionPlace)
  const view = useAskView(place && chatId ? { chatId, at, spec } : null)
  const { feed } = useDecisions(place?.workspaceId ?? '')
  if (!place || !chatId) return undefined
  if (!view) return null
  if (view.state === 'open' || view.state === 'aside') {
    const who = view.agent?.chatId ?? chatId
    // Not in the list (yet, or no longer): it is asked here, so it can always be answered.
    // (The Conductor's own permission may be in it while its question is not.)
    if (!feed?.open.some((s) => s.chatId === who && (!s.main || !!s.ask))) return undefined
    if (place.in === 'agent') return bare ? <p>{spec.question}</p> : null
    return (
      <div className="dec-inline" data-testid="decision-moved">
        <span>{bare ? spec.question : 'Waiting for your decision'}</span>
        <button className="dec-q" onClick={() => decide(place.workspaceId, who, undefined, true)}>
          Decide
        </button>
      </div>
    )
  }
  if (place.in === 'agent') return undefined
  return (
    <div className="dec-inline" data-testid="decision-moved-done">
      {view.state === 'answered' && <Check />}
      <span>
        {bare && spec.question ? `${spec.question} ` : ''}
        {settledLine(view)}
      </span>
    </div>
  )
}
