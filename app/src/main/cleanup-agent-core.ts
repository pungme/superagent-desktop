import { randomBytes } from 'crypto'
import {
  plainLine,
  type CleanupQuestion,
  type CleanupThing
} from '../shared/cleanup-agent'
import { sizeText } from '../shared/big-items'

/**
 * What the clean-up agent's tools accept (shared/cleanup-agent.ts has when it runs). The limits are here and not
 * in its prompt: it never names a path, a process id or a command, only an id from the list this run made. A
 * thing the code did not mark `clear` is refused, and one it did is judged again by its own fresh check in the
 * moment before it goes. The worst a confused or tricked model can do is clear what the rules call rebuildable
 * and unused, or put a badly worded question to the person. No Electron, no file system.
 */
export interface CleanupDeps {
  /** What there is, already marked. */
  things: CleanupThing[]
  /** Names, dates and the like for one thing: never file contents. */
  look: (t: CleanupThing) => Promise<string>
  /** Clears one, after checking again that it may go. Throws nothing: says why not. */
  clear: (t: CleanupThing) => Promise<{ freed: number } | { refused: string }>
  stop: (t: CleanupThing) => Promise<{ freed: number } | { refused: string }>
}

export const MAX_ASKED = 6
export const MAX_LOOKS = 25

export interface CleanupRun {
  list: () => string
  look: (id: unknown) => Promise<string>
  clear: (id: unknown) => Promise<string>
  stop: (id: unknown) => Promise<string>
  ask: (items: unknown) => string
  /** Closes the run: later calls are refused, one already deleting is waited for so its figure counts. */
  end: () => Promise<CleanupResult>
}

export interface CleanupResult {
  freed: number
  stopped: { count: number; bytes: number }
  question: CleanupQuestion | null
  log: string[]
}

export function createCleanupRun(deps: CleanupDeps): CleanupRun {
  // Ids of this run only: nothing remembered or guessed works.
  const byId = new Map(deps.things.map((t) => [randomBytes(4).toString('hex'), t]))
  const gone = new Set<string>()
  const asked = new Map<string, string>()
  const res: CleanupResult = { freed: 0, stopped: { count: 0, bytes: 0 }, question: null, log: [] }
  const busy = new Set<Promise<unknown>>()
  let looks = 0
  let over = false
  const get = (id: unknown): CleanupThing | null =>
    over || typeof id !== 'string' || gone.has(id) ? null : (byId.get(id) ?? null)
  const NO = 'There is nothing with that id on the list.'

  const act = async (id: unknown, how: 'clear' | 'stop'): Promise<string> => {
    const t = get(id)
    if (!t) return NO
    if ((t.kind === 'process') !== (how === 'stop'))
      return t.kind === 'process' ? 'That is a program: use cleanup_stop.' : 'That is not a program: use cleanup_clear.'
    if (t.may !== 'clear') return 'Refused: only the person may decide this one. Use cleanup_ask.'
    gone.add(id as string) // one try each, also while it is being worked on
    const work = deps[how](t).catch((e) => ({ refused: String((e as Error).message) }))
    busy.add(work)
    const r = await work
    busy.delete(work)
    if ('refused' in r) {
      res.log.push(`${t.title}: left, ${r.refused}`)
      return `Left alone: ${r.refused}`
    }
    if (how === 'stop') {
      res.stopped.count++
      res.stopped.bytes += r.freed
    } else res.freed += r.freed
    res.log.push(`${t.title}: ${how === 'stop' ? 'stopped' : 'cleared'}, ${sizeText(r.freed)}`)
    return `${how === 'stop' ? 'Stopped' : 'Cleared'}: ${sizeText(r.freed)}.`
  }

  return {
    list: () =>
      byId.size
        ? [...byId]
            .filter(([id]) => !gone.has(id))
            .map(([id, t]) => `${id} | ${t.may} | ${t.kind} | ${sizeText(t.bytes)} | ${plainLine(t.title, 120)} | ${plainLine(t.detail, 200)}`)
            .join('\n')
        : 'Nothing to look at.',
    look: async (id) => {
      const t = get(id)
      if (!t) return NO
      if (++looks > MAX_LOOKS) return 'That is enough looking. Decide now.'
      return (await deps.look(t).catch(() => 'Could not look.')).slice(0, 4000)
    },
    clear: (id) => act(id, 'clear'),
    stop: (id) => act(id, 'stop'),
    ask: (items) => {
      if (over || !Array.isArray(items)) return NO
      let n = 0
      for (const i of items as { id?: unknown; what?: unknown }[]) {
        const t = get(i?.id)
        if (!t || t.may !== 'ask') continue
        if (asked.size >= MAX_ASKED && !asked.has(i.id as string)) break
        asked.set(i.id as string, plainLine(i.what, 260) || plainLine(t.detail))
        n++
      }
      return n ? `The person will be asked about ${n}.` : 'None of these is one to ask about.'
    },
    end: async () => {
      over = true
      await Promise.all(busy)
      await new Promise((r) => setTimeout(r, 0)) // their figures are added right after
      if (asked.size)
        res.question = {
          items: [...asked]
            .map(([id, what]) => {
              const t = byId.get(id)!
              // The name and the size are the code's; only the sentence is the agent's.
              return { id: t.id, kind: t.kind, title: t.title, what, detail: t.detail, bytes: t.bytes }
            })
            .sort((a, b) => b.bytes - a.bytes)
        }
      return res
    }
  }
}
