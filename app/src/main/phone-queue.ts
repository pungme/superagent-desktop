/**
 * When a phone's queued messages (`queued_sends`) go to a chat's agent.
 *
 * They wait for the turn to end. But a turn also "ends" when its agent is stopped so that another can
 * take over, and sending then gave the message to the agent being left: the switch was undone, or the
 * replacement was started on top of it and the message was gone (review of #716, 2026-12-28). So:
 *
 *  - an end is only noted (`idle`). The queue goes out later, never inside the caller that stopped the
 *    agent, and not while anybody holds the chat (`hold`): a send on its way in, a limit or a refused
 *    sign-in being carried on. A window that restarts its own agent gets `WINDOW_GRACE_MS`.
 *  - `park`: nothing goes out until another turn has run (all accounts out, the chat is going away).
 *  - a row is deleted once its agent showed a sign of life after taking it. One that was cut before
 *    that keeps its row, and the next agent gets it.
 */
export interface PhoneQueueDeps {
  rows(chatId: string): { id: string; text: string }[]
  remove(chatId: string, id: string): void
  generating(chatId: string): boolean
  /** The chat is being deleted: resolves when that is decided. */
  settling(chatId: string): Promise<void> | null
  /** Hand it to the chat's agent, starting one if need be: the session that took it, null when it was
   * answered without one (a command), false when it was refused. */
  send(chatId: string, row: { id: string; text: string }): Promise<string | null | false>
  live(sessionId: string): boolean
  /** Still kept back in this app to go in with the next one (fold-sends.ts). */
  folding(sessionId: string): boolean
}

/** How long a window gets to start its replacement and send what it was cut off from. */
export const WINDOW_GRACE_MS = 3000

type Outcome = 'has-it' | 'cut' | 'died'

let deps: PhoneQueueDeps | null = null
const holds = new Map<string, number>()
const due = new Set<string>()
const parked = new Set<string>()
/** Chats whose next turn end only answers a typed "stop". */
const answers = new Set<string>()
const notBefore = new Map<string, number>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const running = new Set<string>()
/** How often the limit / sign-in recovery took over what a chat's agent had been given. */
const carried = new Map<string, number>()
const waiting = new Map<string, { chatId: string; done: (o: Outcome) => void }>()

export function setPhoneQueueDeps(d: PhoneQueueDeps | null): void {
  deps = d
}

function schedule(chatId: string): void {
  if (!due.has(chatId) || holds.has(chatId) || running.has(chatId) || timers.has(chatId)) return
  const wait = Math.max(0, (notBefore.get(chatId) ?? 0) - Date.now())
  const t = setTimeout(() => {
    timers.delete(chatId)
    if (!due.has(chatId)) return // a Stop, or parked, meanwhile
    if ((notBefore.get(chatId) ?? 0) > Date.now()) return schedule(chatId)
    notBefore.delete(chatId)
    if (!holds.has(chatId)) void run(chatId)
  }, wait)
  ;(t as { unref?: () => void }).unref?.()
  timers.set(chatId, t)
}

/** No turn runs in this chat any more: what waits may go, once nobody holds it. */
export function idle(chatId: string): void {
  if (parked.has(chatId)) return
  if (answers.delete(chatId)) return
  due.add(chatId)
  schedule(chatId)
}

/** A turn runs: whatever kept the queue back is over, and this turn's end sends it. */
export function turnStarted(chatId: string): void {
  parked.delete(chatId)
}

/** Nothing of this chat's queue goes out until the returned function is called. */
export function hold(chatId: string): () => void {
  holds.set(chatId, (holds.get(chatId) ?? 0) + 1)
  let over = false
  return () => {
    if (over) return
    over = true
    const left = (holds.get(chatId) ?? 1) - 1
    if (left > 0) holds.set(chatId, left)
    else holds.delete(chatId)
    schedule(chatId)
  }
}

/** Its window starts the replacement, and sends first what it was cut off from. */
export function windowRestarts(chatId: string): void {
  notBefore.set(chatId, Date.now() + WINDOW_GRACE_MS)
}

/** Keep the queue until another turn has run. */
export function park(chatId: string): void {
  parked.add(chatId)
  due.delete(chatId)
}

/** Unparked without a turn (the wait ended with nothing to send again). */
export function unpark(chatId: string): void {
  parked.delete(chatId)
  idle(chatId)
}

/** The recovery sends the agent's last message again by itself: the queue must not as well. */
export function carriedOn(chatId: string): void {
  carried.set(chatId, (carried.get(chatId) ?? 0) + 1)
}

/** A stop by the person: what waits stays queued for the turn after the next one. */
export function keep(chatId: string): void {
  due.delete(chatId)
}

/** Stopped by a typed "stop": a turn of its own answers that, and its end sends nothing either. */
export function keepPastAnswer(chatId: string): void {
  keep(chatId)
  answers.add(chatId)
}

/** The chat is between two agents, or the queue is going out now. */
export function onItsWay(chatId: string): boolean {
  return holds.has(chatId) || running.has(chatId) || timers.has(chatId)
}

/** The app is quitting or being reset: no agent is started for what waits. It stays queued. */
export function stopPhoneQueue(): void {
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
  due.clear()
  for (const chatId of running) parked.add(chatId)
}

/** The session said something: it has what it was given. */
export function heard(sessionId: string): void {
  if (waiting.has(sessionId) && !deps?.folding(sessionId)) settle(sessionId, 'has-it')
}
/** The session was stopped (`cut`) or ended by itself (`died`). */
export function ended(sessionId: string, how: 'cut' | 'died'): void {
  settle(sessionId, how)
}
/** The person interrupted the chat: agent.ts passes on, or takes back, what its agent had not answered. */
export function interrupted(chatId: string): void {
  for (const [id, w] of waiting) if (w.chatId === chatId) settle(id, 'has-it')
}
function settle(sessionId: string, how: Outcome): void {
  const w = waiting.get(sessionId)
  waiting.delete(sessionId)
  w?.done(how)
}

async function run(chatId: string): Promise<void> {
  const d = deps
  if (!d || running.has(chatId)) return
  running.add(chatId)
  try {
    const settling = d.settling(chatId)
    if (settling) await settling
    due.delete(chatId)
    // Its next turn's end sends them.
    if (d.generating(chatId)) return
    const tried = new Set<string>()
    for (;;) {
      // Another end, a hold or a stop came in between: that decides about the rest.
      if (holds.has(chatId) && !parked.has(chatId)) due.add(chatId)
      if (due.has(chatId) || parked.has(chatId)) return
      const row = d.rows(chatId).find((r) => !tried.has(r.id))
      if (!row) return
      tried.add(row.id)
      const before = carried.get(chatId) ?? 0
      const sessionId = await d.send(chatId, row)
      if (sessionId === false) return // refused: it stays, first in line, for the next turn's end
      const taken = (): boolean => (carried.get(chatId) ?? 0) !== before
      let how: Outcome = 'has-it'
      if (sessionId !== null && !taken())
        how = d.live(sessionId)
          ? await new Promise<Outcome>((done) => waiting.set(sessionId, { chatId, done }))
          : 'cut'
      if (how === 'has-it' || (how === 'died' && taken())) {
        d.remove(chatId, row.id)
        continue
      }
      // An agent that cannot start would be started for ever; the chat says that it stopped.
      if (how === 'died') due.delete(chatId)
      return
    }
  } catch {
    // The rows are still there.
  } finally {
    running.delete(chatId)
    schedule(chatId)
  }
}

export function _resetPhoneQueueForTests(): void {
  stopPhoneQueue()
  for (const m of [holds, notBefore, carried, waiting]) m.clear()
  parked.clear()
  answers.clear()
  running.clear()
}
