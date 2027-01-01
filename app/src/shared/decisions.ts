/**
 * The person's open decisions of one Conductor, one after another (2026-12-30, "these things, its always
 * feel double that we ask 2 places … user can go through it one by one"): the agents' permissions, keys and
 * questions, and the Conductor's own question, in ONE card above its message box (DecisionCard.tsx). Pure
 * rules: what is open, in which order, and how the walk goes on. Main makes the feed (`decisionFeed`), the
 * window keeps the walk. Going on, Later, closing and folding never answer anything.
 */
import type { AskImage } from './agent-images'
import type { ChoiceSpec } from './ask-block'
import { askRisk } from './ask-answer'
import { askSig, leadTicket, parseAskRef } from './ask-link'
import type { ConductorSession } from './conductor'

/** What every notice tells the Conductor about an agent's open question: it is asked once, in the card. */
export const IN_DECISION_CARD =
  'already stands in the person’s decision card and on their phone: do not repeat it, whole or reworded'

/** Who asks: enough of the agent to name it, and what it asks. */
export interface DecisionSource extends Pick<ConductorSession, 'chatId' | 'title' | 'ticket' | 'key' | 'icon'> {
  /** The Conductor's own question or request, not an agent's. */
  main?: true
  approval?: NonNullable<ConductorSession['approval']>
  ask?: ChoiceSpec
  askImages?: AskImage[]
  /** When the message with the question was written. */
  askAt?: number
  updatedAt: number
}

export interface DecisionFeed {
  /** The Conductor's own chat. */
  chatId: string
  /** Its open agents: their chats show a pointer to the card, never the card itself. */
  agents: string[]
  open: DecisionSource[]
}

/** 'stuck': a permission, key or sign-in the agent stands still for. */
export type DecisionKind = 'key' | 'permission' | 'question' | 'go'

export interface Decision extends DecisionSource {
  id: string
  kind: DecisionKind
}

/** A question that lets something out or takes something away: last in line, and named so on the bar. */
export function goWord(ask: Pick<ChoiceSpec, 'question' | 'options'>): 'release' | 'merge' | 'delete' | null {
  const q = `${ask.question ?? ''} ${ask.options[0]?.label ?? ''}`.toLowerCase()
  if (/\b(delete|remove|erase|wipe|force[- ]?push|drop (the |this |that )?(\w+ )?(table|database|db|column|branch|stash|data))\b/.test(q)) return 'delete'
  if (/\b(release|deploy|publish|ship|testflight|app store|go live|push (it |this )?live|roll ?(out|back)|production)\b/.test(q)) return 'release'
  if (/\b(merge|land|push to main)\b/.test(q)) return 'merge'
  return null
}

/** Words the checks can read: English and German. Another script says nothing to them, and nothing is not "harmless". */
const READABLE = /^(?:[A-Za-zÄÖÜäöüß]|\P{L})*$/u

/**
 * Nothing found in the question, its choices, hints or `next` that lets something out, takes something away or cannot be
 * undone. Only to decide whether a long question may be cut under its plain summary (ask-plain.ts): in doubt it may not.
 */
export function harmless(ask: ChoiceSpec): boolean {
  const all = [ask.question ?? '', ask.next ?? '', ...ask.options.flatMap((o) => [o.label, o.hint ?? ''])].join('\n')
  return !goWord(ask) && !askRisk(ask) && READABLE.test(all.normalize('NFC'))
}

/** The question with this Mac's own verdict, for the card and the phone; none reads as "not harmless". */
function judged(ask: ChoiceSpec): ChoiceSpec {
  const { harmless: _said, ...rest } = ask
  return rest.plain && harmless(rest) ? { ...rest, harmless: true } : rest
}

export function decisionId(s: DecisionSource): string | null {
  if (s.approval) return `a:${s.approval.requestId}`
  if (s.ask) return `q:${s.chatId}@${s.askAt ?? ''}#${askSig(s.ask)}`
  return null
}

/** About a key or a saved login: answered by a click only, and the agent's chat has its own line for it. */
export const isKeyTool = (tool = ''): boolean => /__(run_with_key|ask_for_key|sign_in)$/.test(tool)

/**
 * How a yes was pressed. '…-changed': the yes was for a command whose code or key was no
 * longer what the card showed: it allowed nothing. 'auto': Auto-allow, no answer of the person's.
 */
export type AnswerHow = 'always' | 'hour' | 'once-changed' | 'always-changed' | 'hour-changed' | 'turn' | 'auto'
const CHANGED: Partial<Record<AnswerHow, string>> = {
  'once-changed': 'Allow once',
  'always-changed': 'Always allow',
  'hour-changed': 'Allow for 1 hour'
}
export const didNotCount = (how?: AnswerHow): boolean => !!how && how in CHANGED

/** What the answer to a prompt is called, on the card and in the chats. */
export function answerWords(
  allow: boolean,
  tool = '',
  how?: AnswerHow,
  kind?: 'handoff' | 'browser'
): string {
  if (how && didNotCount(how)) return `“${CHANGED[how]}” did not count: the code or the key had changed`
  if (how === 'auto') return 'Allowed by Auto-allow'
  if (kind === 'handoff') return allow ? 'Done' : 'Skipped'
  if (kind === 'browser') return allow ? `Use ${tool}` : 'Stay here'
  if (/__ask_for_key$/.test(tool)) return allow ? 'Saved' : 'No key given'
  if (!allow) return 'Not allowed'
  if (how === 'always') return /__sign_in$/.test(tool) ? 'Always allowed for this project' : 'Always allowed'
  if (how === 'hour') return 'Allowed for 1 hour'
  if (how === 'turn') return 'Allowed for this turn'
  return isKeyTool(tool) ? 'Allowed once' : 'Allowed'
}

/** The one line an answer leaves in the Conductor's chat. `none`: it allowed nothing, so no tick. */
export function answerLine(a: { text: string; none?: boolean; phone?: boolean; ticket?: number | null; title?: string }): string {
  const who = [a.ticket != null ? `#${a.ticket}` : '', a.title ?? ''].filter(Boolean).join(' ')
  return `${a.none ? '–' : '✓'} You${a.phone ? ', on your phone' : ''}: ${a.text}${who ? ` · ${who}` : ''}`
}

export function toDecision(s: DecisionSource): Decision | null {
  const id = decisionId(s)
  if (!id) return null
  const kind: DecisionKind = s.approval
    ? isKeyTool(s.approval.toolName)
      ? 'key'
      : 'permission'
    : goWord(s.ask!)
      ? 'go'
      : 'question'
  return { ...s, id, kind }
}

const RANK: Record<DecisionKind, number> = { key: 0, permission: 0, question: 1, go: 2 }

/** Agents that stand still first, then questions, then what lets something out; the oldest first in each. */
export function inOrder(list: readonly Decision[]): Decision[] {
  return [...list].sort(
    (a, b) => RANK[a.kind] - RANK[b.kind] || (a.askAt ?? a.updatedAt) - (b.askAt ?? b.updatedAt) || (a.id < b.id ? -1 : 1)
  )
}

/** One open request of a chat, as `decisionFeed` asks for them. */
export interface OpenRequest {
  approval: NonNullable<ConductorSession['approval']>
  at: number
}

/**
 * What is open now, from the Conductor's state. `main` is its own open question; `requestsOf` gives every
 * open request of a chat (its newest alone is in the state): all of an agent's, so one that comes in never
 * takes the place of the one being read, and the Conductor's own, which stand in the same line. A copy of an agent's
 * question that the Conductor put in its own chat is that agent's: it names the agent, and is left out while
 * the agent has something open itself.
 */
export function decisionFeed(
  chatId: string,
  sessions: readonly ConductorSession[],
  main?: { ask: ChoiceSpec; at?: number; images?: AskImage[] },
  requestsOf: (chatId: string, root?: string) => OpenRequest[] = () => []
): DecisionFeed {
  const open: DecisionSource[] = []
  for (const s of sessions) {
    // Never by "needs you": a mark by hand (Later, Waiting, Not finished, Done) takes that state's place, and the
    // question stands open all the same. Answered, withdrawn or closed, it is no longer in the state.
    if (s.status === 'closed' || s.status === 'working' || s.signIn || (!s.approval && !s.ask)) continue
    const who = {
      chatId: s.chatId,
      title: s.title,
      ticket: s.ticket,
      ...(s.key ? { key: s.key } : {}),
      ...(s.icon ? { icon: s.icon } : {})
    }
    if (s.approval) {
      const all = requestsOf(s.chatId, s.approval.root)
      const shown = s.approval.requestId
      if (!all.some((r) => r.approval.requestId === shown)) open.push({ ...who, approval: s.approval, updatedAt: s.updatedAt })
      for (const r of all) open.push({ ...who, approval: r.approval, updatedAt: r.at })
      continue
    }
    open.push({
      ...who,
      updatedAt: s.updatedAt,
      ...{
            ask: judged(s.ask!),
            ...(s.askAt ? { askAt: s.askAt } : {}),
            ...(s.askImages?.length ? { askImages: s.askImages } : {})
          }
    })
  }
  const own = { chatId, title: 'The Conductor', ticket: null, main: true as const }
  for (const r of requestsOf(chatId)) open.push({ ...own, approval: r.approval, updatedAt: r.at })
  if (main) {
    const named = parseAskRef((main.ask as { ask?: unknown }).ask)?.ticket ?? leadTicket(main.ask)
    if (named == null || !open.some((s) => s.ticket === named))
      open.push({
        ...own,
        ask: judged(main.ask),
        ...(main.at ? { askAt: main.at } : {}),
        ...(main.images?.length ? { askImages: main.images } : {}),
        updatedAt: main.at ?? 0
      })
  }
  return { chatId, agents: sessions.filter((s) => s.status !== 'closed').map((s) => s.chatId), open }
}

/** What `conductor.get {decisions: 1}` adds to a phone's answer: everything that is open, in order, under stable ids. */
export interface PhoneDecisions {
  v: 1
  open: (DecisionSource & { id: string })[]
}

/**
 * The feed as a phone reads it. The Conductor's own question goes along only with the time it was asked: that is
 * what lets the Mac take one answer to it, from whichever place is first.
 */
export function phoneFeed(feed: DecisionFeed): PhoneDecisions {
  const open = feed.open
    .filter((s) => !s.main || s.approval || s.askAt)
    .map(toDecision)
    .filter((x): x is Decision => !!x)
  return { v: 1, open: inOrder(open).map(({ kind: _kind, ...rest }) => rest) }
}

/**
 * What the phone's Live Activity counts as "needs you": what stands in the phone's list, in its order, so it never says
 * "finished" while a question is there. Left out on purpose: the question of an agent the PERSON put on Later (`later`):
 * they said "not now", and the Lock Screen keeps to it; the list still has it. A Later, Waiting or Not finished that the
 * Conductor or Superagent set is not theirs, and counts. An agent that needs the person for something the list does not
 * hold (an expired sign-in) counts too.
 */
export function needsPerson(
  feed: DecisionFeed,
  sessions: readonly Pick<ConductorSession, 'chatId' | 'state'>[],
  later: (chatId: string) => boolean
): { chatId: string; request?: string }[] {
  const listed = phoneFeed(feed).open
  const rest = sessions.filter((s) => s.state === 'needs-you' && !listed.some((d) => d.chatId === s.chatId))
  return [
    ...listed
      .filter((d) => !later(d.chatId))
      .map((d) => ({ chatId: d.chatId, ...(d.approval ? { request: d.approval.requestId } : {}) })),
    ...rest.map((s) => ({ chatId: s.chatId }))
  ]
}

/** How a decision ended. `by`: here (this window), a phone, or nobody (it went away). */
export interface Settled {
  text: string
  by: 'here' | 'phone' | 'auto' | 'gone'
  at: number
  /** It allowed nothing (`didNotCount`): no tick. */
  none?: boolean
}

export interface Walk {
  /** Every decision of this round, the settled ones too: "Decision 2 of 3" counts these. */
  round: string[]
  items: Record<string, Decision>
  done: Record<string, Settled>
  later: string[]
  /** The one on screen. */
  cur: string | null
  /** bar: one line. card: `cur` is on screen. end: "That's all". */
  mode: 'bar' | 'card' | 'end'
  /** Came in while the card was up. */
  fresh: number
}

export const EMPTY_WALK: Walk = { round: [], items: {}, done: {}, later: [], cur: null, mode: 'bar', fresh: 0 }

export const openIds = (w: Walk): string[] => w.round.filter((id) => !w.done[id])
/** Still to do in this round: open, and not kept for later. */
export const waitingIds = (w: Walk): string[] => openIds(w).filter((id) => !w.later.includes(id))

/** The next one after `from` that waits, going round to the ones before it. */
export function nextOf(w: Walk, from = w.cur): string | null {
  const i = from ? w.round.indexOf(from) : -1
  const wait = new Set(waitingIds(w))
  return [...w.round.slice(i + 1), ...w.round.slice(0, i + 1)].find((id) => id !== from && wait.has(id)) ?? null
}

/**
 * The feed changed. The card on screen is never replaced: something new for an agent that stands still goes
 * next, anything else last, and one that went away while on screen stays there, settled, until the person
 * goes on. With no round begun the order is made anew.
 */
export function sync(w: Walk, now: readonly Decision[], at: number): Walk {
  const live = new Map(now.map((d) => [d.id, d]))
  const done = { ...w.done }
  // One that is open again without a new id (an answer that did not go through) is settled by nobody.
  for (const id of w.round) {
    if (!done[id] && !live.has(id)) done[id] = { text: 'No longer open', by: 'gone', at }
    else if (done[id]?.by === 'gone' && live.has(id)) delete done[id]
  }
  const begun = w.mode !== 'bar' || Object.values(w.done).some((d) => d.by !== 'gone')
  // Gone without an answer and never looked at: nothing to say about it.
  let round = w.round.filter((id) => done[id]?.by !== 'gone' || id === w.cur)
  const added = inOrder(now.filter((d) => !w.round.includes(d.id)))
  const items = { ...w.items, ...Object.fromEntries(live) }
  if (!begun) round = inOrder([...live.values()]).map((d) => d.id)
  else {
    let next = w.cur ? round.indexOf(w.cur) + 1 : 0
    // After those that already stand still there: the one that waits longer comes first.
    while (next < round.length && !done[round[next]] && RANK[items[round[next]].kind] === 0) next++
    for (const d of added) {
      if (RANK[d.kind] === 0) round.splice(next++, 0, d.id)
      else round.push(d.id)
    }
  }
  const keep = new Set(round)
  const out: Walk = {
    ...w,
    round,
    items: Object.fromEntries(Object.entries(items).filter(([id]) => keep.has(id))),
    done: Object.fromEntries(Object.entries(done).filter(([id]) => keep.has(id))),
    later: w.later.filter((id) => keep.has(id) && !done[id]),
    fresh: w.mode === 'card' ? w.fresh + added.length : 0
  }
  if (out.mode === 'card') return same(w, out)
  // "That's all" is over when something new waits.
  if (out.mode === 'end' && added.length) return show(out, added[0].id)
  if (out.mode === 'end') return openIds(out).length || Object.keys(out.done).length ? same(w, out) : EMPTY_WALK
  // One alone needs no bar to open it, unless the person folded it.
  const wait = waitingIds(out)
  if (!out.round.length) return w.round.length ? EMPTY_WALK : w
  if (wait.length === 1 && openIds(out).length === 1 && !w.round.includes(wait[0])) return show(out, wait[0])
  return same(w, out)
}

function same(a: Walk, b: Walk): Walk {
  return JSON.stringify(a) === JSON.stringify(b) ? a : b
}

/** Put this one on screen; one kept for later is taken up again. */
export function show(w: Walk, id: string): Walk {
  if (!w.items[id]) return w
  return { ...w, cur: id, mode: 'card', later: w.later.filter((x) => x !== id) }
}

/** On to the next, or "That's all". A single one that was answered just goes. */
export function goOn(w: Walk): Walk {
  const n = nextOf(w)
  if (n) return { ...w, cur: n, mode: 'card' }
  if (w.round.length === 1 && !openIds(w).length) return EMPTY_WALK
  if (w.round.length === 1) return { ...w, cur: null, mode: 'bar', fresh: 0 }
  return { ...w, mode: 'end', cur: null, fresh: 0 }
}

/** Not now: the agent keeps waiting, nothing is sent. */
export function later(w: Walk, id: string): Walk {
  if (w.done[id]) return w
  return goOn({ ...w, cur: id, later: w.later.includes(id) ? w.later : [...w.later, id] })
}

export function previous(w: Walk): Walk {
  const i = w.cur ? w.round.indexOf(w.cur) : -1
  return i > 0 ? show(w, w.round[i - 1]) : w
}

export function settle(w: Walk, id: string, s: Settled): Walk {
  if (!w.round.includes(id)) return w
  const was = w.done[id]
  if (was && was.by !== 'gone') return w
  return { ...w, done: { ...w.done, [id]: s }, later: w.later.filter((x) => x !== id) }
}

/** The answer did not go through: it waits again. */
export function reopen(w: Walk, id: string): Walk {
  if (!w.done[id]) return w
  const done = { ...w.done }
  delete done[id]
  return { ...w, done, ...(w.mode === 'end' ? { mode: 'bar' as const } : {}) }
}

/** Back to one line; what was settled leaves the round, what waits stays, in its order made anew. */
export function fold(w: Walk): Walk {
  const round = inOrder(openIds(w).map((id) => w.items[id])).map((d) => d.id)
  if (!round.length) return EMPTY_WALK
  return {
    round,
    items: Object.fromEntries(round.map((id) => [id, w.items[id]])),
    done: {},
    later: w.later,
    cur: null,
    mode: 'bar',
    fresh: 0
  }
}

const list = (w: string[]): string =>
  w.length > 1 ? `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}` : (w[0] ?? '')

/** "a key, a question and a release" beside "3 need your decision". */
export function kindsLine(ds: readonly Decision[]): string {
  const words: string[] = []
  const add = (n: number, one: string, many: string): void => {
    if (n) words.push(n === 1 ? one : `${n} ${many}`)
  }
  const of = (k: DecisionKind): number => ds.filter((d) => d.kind === k).length
  add(of('key'), 'a key', 'keys')
  add(of('permission'), 'a permission', 'permissions')
  add(of('question'), 'a question', 'questions')
  for (const [w, one, many] of [
    ['release', 'a release', 'releases'],
    ['merge', 'a merge', 'merges'],
    ['delete', 'something to delete', 'to delete']
  ] as const)
    add(ds.filter((d) => d.kind === 'go' && goWord(d.ask!) === w).length, one, many)
  return list(words)
}

/** One word for the list of all. */
export function kindWord(d: Decision): string {
  if (d.kind === 'key') return 'Key'
  if (d.kind === 'permission') return 'Permission'
  if (d.kind === 'question') return 'Question'
  const w = goWord(d.ask!)
  return w === 'delete' ? 'Delete' : w === 'merge' ? 'Merge' : 'Release'
}

/** A new card takes no answer for this long, and a press in that time starts it again. */
export const PAUSE_MS = 700
/** How long the answer stands on the card before the next one comes. */
export const ANSWERED_MS = 650
