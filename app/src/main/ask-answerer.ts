/**
 * `conductor_answer_ask`: the Conductor answers an agent's open ask as if the person clicked the
 * option on its card (shared/ask-answer.ts has the rules; main/ask-ledger.ts `answer` does the
 * delivery: the same claim-then-send as a click, so the card, the phone and the "asks the person"
 * list all close). No Electron here: everything it looks at is handed in, so it is unit-tested.
 */
import type { ChoiceSpec } from '../shared/ask-block'
import { IN_DECISION_CARD } from '../shared/decisions'
import {
  askSig,
  mayAnswer,
  parseAskRef,
  sameWords,
  settledLine,
  sigHash,
  type AskView
} from '../shared/ask-link'
import {
  allowsFreeText,
  clickText,
  findProof,
  matchPick,
  selfDecision,
  type Basis,
  type PersonMsg
} from '../shared/ask-answer'

export interface AnswerDeps {
  /** The agent's open question right now, or undefined. */
  openAsk(chatId: string): ChoiceSpec | undefined
  /** When the agent asked it. */
  askedAt(chatId: string, spec: ChoiceSpec): number | null
  /** An open permission prompt (hook gate or Conductor approval) or a sign-in wait of this agent. */
  hasPermission(chatId: string): boolean
  /** What the card shows for it (ledger.viewOf). */
  view(chatId: string, spec: ChoiceSpec): AskView
  /** The person's messages Main has not finished a turn on (never a notice). */
  turnPersonMessages(mainChatId: string): PersonMsg[]
  /** The person's messages in Main, newest last. */
  personMessages(mainChatId: string): PersonMsg[]
  /** When the person last looked at the agent. */
  seenAt(chatId: string): number | null
  /** The settled answer through the ledger (claim, record, deliver). */
  answer(
    chatId: string,
    spec: ChoiceSpec,
    text: string,
    how: { via: 'conductor' | 'auto'; why?: string }
  ): Promise<{ ok: true } | { ok: false; error: string }>
  selfEnabled(): boolean
  rule(id: string): { text: string; enabled: boolean } | null
  memory(key: string): { text: string; kind: string; updatedAt: number } | null
  /** An answer the person gave to this very question before (a click, the phone, words), newest. */
  earlierAnswer(spec: ChoiceSpec, chatId: string): { choice: string; q: string; at: number } | null
  /** Self-answers logged for this agent (newest last). */
  selfLog(chatId: string): { at: number; sig: string }[]
  logSelf(e: {
    at: number
    chatId: string
    ticket: number | null
    sig: string
    question: string
    label: string
    reason: string
  }): void
  /** One short line in Main's chat. */
  notice(mainChatId: string, line: string): void
  now(): number
}

export interface Agent {
  chatId: string
  ticket: number | null
  name: string
}

export type Outcome = { ok: true; line: string; label: string } | { ok: false; refused: string }

/** Why self mode is refused while the person's switch is off. */
export const SELF_OFF =
  `the person has not let the Conductor answer questions for them (Settings → Conductor, off). The question ${IN_DECISION_CARD}; only their own answer goes to the agent.`

const no = (refused: string): Outcome => ({ ok: false, refused: `Not answered: ${refused}` })

/** The open ask of the agent that this call may answer, or the reason it may not. */
function target(
  d: AnswerDeps,
  agent: Agent,
  askId: string | undefined,
  allowAside: boolean
): { spec: ChoiceSpec; at: number } | string {
  if (d.hasPermission(agent.chatId))
    return 'this agent has a permission request (or a sign-in) open: only the person answers that, on its card'
  const spec = d.openAsk(agent.chatId)
  if (!spec) return `${agent.name} has no open question (it may have been answered or moved on)`
  if (askId) {
    const ref = parseAskRef(askId)
    if (!ref) return 'the ask id is not in the form "N/xxxxxxxx"'
    if (agent.ticket != null && ref.ticket !== agent.ticket)
      return 'that ask id belongs to another agent'
    if (ref.hash !== sigHash(askSig(spec)))
      return "that is not the agent's open question any more (it asked something newer): read it again"
  }
  const view = d.view(agent.chatId, spec)
  if (!(view.state === 'open' || (allowAside && view.state === 'aside')))
    return view.state === 'answered'
      ? `it is already answered (${settledLine(view)})`
      : view.state === 'gone'
        ? 'it is no longer open: the agent moved on'
        : 'the person set it aside with "Not now": only they can bring it back'
  if (!mayAnswer(view)) return 'it is not open'
  return { spec, at: d.askedAt(agent.chatId, spec) ?? 0 }
}

export function createAnswerer(d: AnswerDeps): {
  relay(i: {
    mainChatId: string
    agent: Agent
    ask?: string
    quote: string
    freeText?: boolean
  }): Promise<Outcome>
  self(i: {
    mainChatId: string
    agent: Agent
    ask?: string
    basis: { kind: Basis['kind']; ref: string; reason?: string }
    mentioned: boolean
  }): Promise<Outcome>
} {
  return {
    async relay(i) {
      const quote = (i.quote ?? '').trim()
      if (!quote)
        return no(
          "it needs the person's words as proof (their own message, quoted). Never answer for them without it."
        )
      const turn = d.turnPersonMessages(i.mainChatId)
      if (!turn.length)
        return no(
          'the person has written nothing in this turn (it was started by a notice, a heartbeat or a watch). Only their own words in the current turn can answer an ask.'
        )
      const t = target(d, i.agent, i.ask, true)
      if (typeof t === 'string') return no(t)
      const proof = findProof(quote, turn, { after: t.at, ticket: i.agent.ticket })
      if (!proof.ok) return no(proof.why)
      const picked = matchPick(quote, t.spec)
      let text: string
      if (picked.ok) text = clickText(picked.labels)
      else if (i.freeText && allowsFreeText(t.spec)) {
        // Their own words, verbatim, as the card's "Other…" sends them.
        if (/\?/.test(quote)) return no('the quote is a question, not an answer')
        text = quote
      } else
        return no(
          `${picked.why}${i.freeText ? ' (this ask does not take an answer in free words)' : ''}. The question ${IN_DECISION_CARD}. Say in one line that their answer was not clear enough to send and that they can pick there; never guess.`
        )
      const sent = await d.answer(i.agent.chatId, t.spec, text, { via: 'conductor' })
      if (!sent.ok)
        return no(`it could not be delivered (${sent.error}); the question is open again`)
      return {
        ok: true,
        label: text,
        line: `Sent "${text}" to ${i.agent.name} as the person's answer to its question; its card is marked answered. Tell the person in one line which option was sent.`
      }
    },

    async self(i) {
      // Off by default (2026-12-21): nothing is looked at, nothing is sent; the question stays the person's.
      if (!d.selfEnabled()) return no(SELF_OFF)
      const t = target(d, i.agent, i.ask, false)
      if (typeof t === 'string') return no(t)
      // The saved decision is looked up, never taken from the caller's words.
      let basis: Basis | null = null
      const b = i.basis
      if (b.kind === 'rule') {
        const r = d.rule(b.ref)
        if (!r || !r.enabled) return no('that rule does not exist or is switched off')
        basis = { kind: 'rule', text: r.text, ref: b.ref }
      } else if (b.kind === 'memory') {
        const m = d.memory(b.ref)
        if (!m) return no('no such saved note')
        if (m.kind !== 'decision' && m.kind !== 'preference')
          return no('only a saved decision or preference can settle a question')
        if (m.updatedAt >= t.at)
          return no('that note was written after the question was asked: it cannot have settled it')
        basis = { kind: 'memory', text: m.text, ref: b.ref }
      } else if (b.kind === 'person_message') {
        const hit = d
          .personMessages(i.mainChatId)
          .find((m) => m.text.includes(b.ref) && b.ref.trim().length >= 6)
        if (!hit) return no('that is not something the person wrote in this conversation')
        basis = { kind: 'person_message', text: hit.text.slice(0, 500), ref: b.ref.slice(0, 80) }
      } else if (b.kind === 'obvious') {
        basis = { kind: 'obvious', text: (b.reason ?? '').slice(0, 300), ref: b.ref, pick: b.ref }
      } else {
        const e = d.earlierAnswer(t.spec, i.agent.chatId)
        if (!e) return no('the person has not answered this question before')
        basis = {
          kind: 'earlier_answer',
          text: `"${e.q}" → ${e.choice}`,
          ref: e.q,
          label: e.choice
        }
      }
      const now = d.now()
      const sig = askSig(t.spec)
      const log = d.selfLog(i.agent.chatId)
      const seen = d.seenAt(i.agent.chatId)
      const last = log[log.length - 1]
      const decision = selfDecision(t.spec, basis, {
        enabled: d.selfEnabled(),
        askedAt: t.at,
        now,
        seenAfterAsk: seen != null && seen > t.at,
        mentionedAfterAsk: i.mentioned,
        recentSelf: log.filter((x) => now - x.at < 3600_000).length,
        // Another scope does not make it a new question here: the agent writes the scope.
        askedAgain: !!last && sameWords(last.sig, t.spec) && t.at > last.at
      })
      if (!decision.ok) return no(decision.why)
      const sent = await d.answer(i.agent.chatId, t.spec, decision.label, {
        via: 'auto',
        why: decision.reason
      })
      if (!sent.ok)
        return no(`it could not be delivered (${sent.error}); the question is open again`)
      d.logSelf({
        at: now,
        chatId: i.agent.chatId,
        ticket: i.agent.ticket,
        sig,
        question: (t.spec.question ?? '').slice(0, 300),
        label: decision.label,
        reason: decision.reason
      })
      const line = `Answered ${i.agent.name}'s question with "${decision.label}" because ${decision.reason}.`
      d.notice(i.mainChatId, line)
      return {
        ok: true,
        label: decision.label,
        line: `${line} The agent's card says it was answered by the Conductor. Mention it to the person in one line only if the notice is not enough; do not repeat it.`
      }
    }
  }
}
