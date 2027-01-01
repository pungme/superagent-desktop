import { create } from 'zustand'
import {
  ANSWERED_MS,
  EMPTY_WALK,
  answerWords,
  fold,
  goOn,
  later,
  previous,
  reopen,
  settle,
  show,
  sync,
  toDecision,
  waitingIds,
  type Decision,
  type DecisionFeed,
  didNotCount,
  type AnswerHow,
  type Settled,
  type Walk
} from '../../../shared/decisions'
import { onAnswered, onUnanswered } from './permission-answered'
import { endedAsks } from './ended-asks'
import { openConductor } from './open-conductor'
import { useStore } from '../state'

/**
 * The open decisions of each Conductor on screen and where the person is in them (shared/decisions.ts has the
 * rules). One per project, however many places look: the card above the Conductor's message box, the quiet
 * pointers in the agents' chats and on their cards. Nothing in here answers anything.
 */
interface One {
  feed: DecisionFeed | null
  walk: Walk
  /** Bumped when a pointer asked for the card: it lights up once. */
  flash: number
  /** The agent whose own chat the person came from. */
  back?: { chatId: string; label: string }
  /** Asked for before the list was here (from Today): shown as soon as it is. */
  want?: { chatId: string; requestId?: string; at: number }
  /** Questions whose answer did not go through, and why. */
  failed?: Record<string, string>
  /** The card shows the list of all. */
  list?: boolean
}
const NONE: One = { feed: null, walk: EMPTY_WALK, flash: 0 }

export const useDecisionStore = create<{ of: Record<string, One> }>(() => ({ of: {} }))

const get = (ws: string): One => useDecisionStore.getState().of[ws] ?? NONE
function put(ws: string, next: Partial<One>): void {
  useDecisionStore.setState((s) => ({ of: { ...s.of, [ws]: { ...(s.of[ws] ?? NONE), ...next } } }))
}

/** How long a card that was asked for before its list came is still wanted. */
const WANT_MS = 10_000

const timers = new Map<string, ReturnType<typeof setTimeout>>()
/** What was answered (or went away) while on screen: say so for a moment, then on. */
function afterSettled(ws: string, id: string, by: Settled['by']): void {
  const w = get(ws).walk
  if (w.cur !== id || w.mode !== 'card') return
  // Answered elsewhere with more to do: the card stays put, so nothing slides under the pointer.
  const alone = !waitingIds(w).length
  if (by !== 'here' && by !== 'auto' && !alone) return
  clearTimeout(timers.get(ws))
  timers.set(
    ws,
    setTimeout(
      () => {
        const now = get(ws).walk
        if (now.cur === id && now.mode === 'card' && now.done[id]) move(ws, goOn)
      },
      by === 'here' || by === 'auto' ? ANSWERED_MS : 4000
    )
  )
}

function move(ws: string, f: (w: Walk) => Walk): void {
  const one = get(ws)
  const walk = f(one.walk)
  if (walk !== one.walk) put(ws, { walk, list: false })
}

export function settled(ws: string, id: string, s: Omit<Settled, 'at'>): void {
  const before = get(ws).walk
  const walk = settle(before, id, { ...s, at: Date.now() })
  if (walk === before) return
  put(ws, { walk, failed: { ...get(ws).failed, [id]: '' } })
  afterSettled(ws, id, s.by)
}

export const decisions = {
  start: (ws: string): void => move(ws, (w) => (waitingIds(w)[0] ?? w.round[0] ? show(w, waitingIds(w)[0] ?? w.round[0]) : w)),
  show: (ws: string, id: string): void => move(ws, (w) => show(w, id)),
  next: (ws: string): void => move(ws, goOn),
  later: (ws: string, id: string): void => move(ws, (w) => later(w, id)),
  /** On to the one after it, whatever became of it; nothing is kept for later by this. */
  step: (ws: string): void =>
    move(ws, (w) => {
      const n = w.round[(w.round.indexOf(w.cur ?? '') + 1) % w.round.length]
      return n && n !== w.cur ? show(w, n) : w
    }),
  previous: (ws: string): void => move(ws, previous),
  fold: (ws: string): void => move(ws, fold),
  /** The answer to a question did not reach the agent: it waits again and says why. */
  failed: (ws: string, id: string, why: string): void => {
    clearTimeout(timers.get(ws))
    move(ws, (w) => reopen(w, id))
    put(ws, { failed: { ...get(ws).failed, [id]: why } })
  },
  seenNew: (ws: string): void => {
    const w = get(ws).walk
    if (w.fresh) put(ws, { walk: { ...w, fresh: 0 } })
  },
  list: (ws: string, on: boolean): void => put(ws, { list: on }),
  goneBack: (ws: string): void => put(ws, { back: undefined })
}

/**
 * From a pointer: this agent's decision in front, in the Conductor's chat, lit up once. `from`: the agent's
 * chat was open by itself, so the way back stands above the card. `question`: from a question in a message,
 * so that one, should the chat have a request open as well. `requestId`: the row named this request, so
 * exactly that one, whatever else the chat has open; once it is over, what this chat has open next.
 *
 * Never another chat's: a card of one that was up folds to the bar when there is none to show here yet.
 * False: the named request is over and the chat has nothing else. Nothing was touched then.
 */
export function decide(ws: string, chatId: string, from?: string, question = false, requestId?: string): boolean {
  const w = get(ws).walk
  const over = (r?: string): boolean => !!r && endedAsks.has(r)
  const mine = w.round.filter(
    (id) => w.items[id].chatId === chatId && !w.done[id] && !over(w.items[id].approval?.requestId)
  )
  const asked = question ? mine.filter((x) => w.items[x].ask) : []
  const of = asked.length ? asked : mine
  const named = requestId && !over(requestId)
  const id = named
    ? mine.find((x) => w.items[x].approval?.requestId === requestId)
    : of.includes(w.cur ?? '')
      ? w.cur!
      : of[0]
  if (requestId && !named && !id) return false
  const back = from ? { chatId, label: from } : undefined
  if (id) {
    move(ws, (x) => (x.cur === id && x.mode === 'card' ? x : show(x, id)))
    put(ws, { flash: get(ws).flash + 1, back, want: undefined })
  } else {
    move(ws, (x) => (x.mode === 'card' ? fold(x) : x))
    put(ws, { back, want: { chatId, requestId, at: Date.now() } })
  }
  // An agent opened beside the Conductor stays where it is.
  if (from) void openConductor(ws)
  return true
}

export function backTo(ws: string): void {
  const b = get(ws).back
  if (!b) return
  put(ws, { back: undefined })
  useStore.getState().selectChat(ws, b.chatId)
}

const watching = new Map<string, { n: number; stop: () => void }>()

/** Keep a project's decisions up to date while somebody shows them; returns the stop. */
export function watchDecisions(ws: string): () => void {
  const had = watching.get(ws)
  if (had) had.n++
  else {
    let live = true
    let timer: ReturnType<typeof setTimeout> | null = null
    let turn = 0
    const load = async (): Promise<void> => {
      timer = null
      const mine = ++turn
      const feed = await window.cove.conductorDecisions(ws).catch(() => undefined)
      if (!live || mine !== turn || feed === undefined) return
      const now = (feed?.open ?? []).map(toDecision).filter((d): d is Decision => !!d)
      const w = get(ws).walk
      // The question on screen is gone: how it was answered, before the card says anything.
      const cur = w.cur && !w.done[w.cur] && !now.some((d) => d.id === w.cur) ? w.items[w.cur] : undefined
      if (cur?.ask) {
        const [v] = await window.cove
          .asksViews([{ chatId: cur.chatId, at: cur.askAt ?? null, spec: cur.ask }])
          .catch(() => [])
        if (!live || mine !== turn) return
        if (v?.state === 'answered' && v.choice.length)
          settled(ws, cur.id, {
            text: v.choice.join(', '),
            by: v.via === 'phone' ? 'phone' : v.via === 'auto' ? 'auto' : 'here'
          })
      }
      const before = get(ws)
      let walk = sync(before.walk, now, Date.now())
      // One card alone opens by itself, but not in answer to a Decide that named another chat.
      const asked = before.want && Date.now() - before.want.at < WANT_MS ? before.want : undefined
      if (asked && walk.mode === 'card' && before.walk.mode !== 'card' && walk.items[walk.cur!].chatId !== asked.chatId)
        walk = fold(walk)
      if (walk !== before.walk || JSON.stringify(feed) !== JSON.stringify(before.feed)) put(ws, { feed, walk })
      const want = before.want
      const wanted = (id: string): boolean => {
        const it = walk.items[id]
        if (it.approval && endedAsks.has(it.approval.requestId)) return false
        return !walk.done[id] && it.chatId === want?.chatId && (!want.requestId || it.approval?.requestId === want.requestId)
      }
      if (want && walk.round.some(wanted)) {
        put(ws, { want: undefined })
        if (Date.now() - want.at < WANT_MS) decide(ws, want.chatId, undefined, false, want.requestId)
      }
      if (walk.cur && walk.done[walk.cur]?.by === 'gone' && !before.walk.done[walk.cur])
        afterSettled(ws, walk.cur, 'gone')
    }
    const soon = (): void => {
      timer ??= setTimeout(() => void load(), 30)
    }
    const words = (id: string, allow: boolean, how?: AnswerHow): string => {
      const a = get(ws).walk.items[`a:${id}`]?.approval
      return answerWords(allow, a?.toolName, how, a?.kind)
    }
    const offs = [
      window.cove.onConductorChanged((p) => p.workspaceId === ws && soon()),
      window.cove.onAsksChanged(soon),
      onAnswered((a) =>
        settled(ws, `a:${a.requestId}`, { text: words(a.requestId, a.allow, a.how), by: 'here', none: didNotCount(a.how) })
      ),
      onUnanswered((id) => {
        clearTimeout(timers.get(ws))
        move(ws, (w) => reopen(w, `a:${id}`))
      }),
      window.cove.onGuardrailResolved((id, end) => {
        if (!end?.outcome) return soon()
        settled(ws, `a:${id}`, {
          text: words(id, end.outcome === 'approved', end.how),
          none: didNotCount(end.how),
          by: end.how === 'auto' ? 'auto' : end.by === 'ios' ? 'phone' : 'here'
        })
        soon()
      })
    ]
    void load()
    watching.set(ws, {
      n: 1,
      stop: () => {
        live = false
        if (timer) clearTimeout(timer)
        offs.forEach((f) => f())
      }
    })
  }
  return () => {
    const w = watching.get(ws)
    if (!w || --w.n > 0) return
    w.stop()
    watching.delete(ws)
  }
}

export function useDecisions(ws: string): One {
  return useDecisionStore((s) => s.of[ws]) ?? NONE
}
