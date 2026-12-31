import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'fs'
import { homedir } from 'os'
import { dirname, isAbsolute, join, resolve } from 'path'
import { conductorOfWorker } from './conductor-store'
import { getDb, kvGet, kvSet } from './store'
import { UNREAD, watchActIn, type ActEnv, type WatchAct } from './watch-acts'

/**
 * Which chats work on an Apple Watch message. Such a message is never the person's go, so until they
 * write in that chat themself (Mac or iPhone) a command that releases, deploys, merges, pushes to a
 * main branch or deletes, or that cannot be read, asks first (hooks.ts), and a Conductor's brief for one is refused
 * (conductor-tools.ts). A notice or a resume of Superagent's does not end it. What a Conductor orders
 * in such a turn carries it to the agent, also when the brief is held for later. Kept over a restart.
 */
const KEY = 'watch.turns'
interface Kept {
  /** Chat → since when. */
  turns: Record<string, number>
  /** Chats with a brief on its way that was ordered in such a turn. */
  orders: string[]
}
let kept: Kept | null = null

function state(): Kept {
  if (kept) return kept
  let v: Partial<Kept> = {}
  try {
    v = (JSON.parse(kvGet(KEY) || '{}') ?? {}) as Partial<Kept>
  } catch {
    // nothing kept, or no store
  }
  return (kept = { turns: { ...v.turns }, orders: Array.isArray(v.orders) ? v.orders : [] })
}
function save(): void {
  try {
    kvSet(KEY, JSON.stringify(state()))
  } catch {
    // it still holds until a restart
  }
}
const mainOf = (chatId: string): string | null => {
  try {
    return conductorOfWorker(getDb(), chatId)?.chatId ?? null
  } catch {
    return null
  }
}

export const isWatchTurn = (chatId: string | null | undefined): boolean => !!chatId && Object.hasOwn(state().turns, chatId)

/** A message is given to a chat's agent (agent.ts `sendToAgent`, every way in). */
export function noteSend(
  chatId: string,
  m: { watch?: boolean; person?: boolean; conductor?: boolean; running?: boolean }
): void {
  const s = state()
  const on = (): void => {
    s.turns[chatId] = Date.now()
    save()
  }
  const off = (): void => {
    if (!isWatchTurn(chatId)) return
    delete s.turns[chatId]
    save()
  }
  if (m.watch) return on()
  if (m.person) {
    // The turn the Watch started still runs: what they add to it does not make it theirs.
    if (!m.running) off()
    return
  }
  if (!m.conductor) return
  const main = mainOf(chatId)
  const ordered = s.orders.includes(chatId)
  if (ordered) s.orders = s.orders.filter((id) => id !== chatId)
  // A later order does not end it: what the person wrote to the Conductor may be about something else.
  if (ordered || isWatchTurn(main)) on()
}

/**
 * The Conductor gives an agent a brief: it may be delivered long after this turn (a held agent).
 * `from`: the Conductor's chat, or the agent whose work it is about (a reviewer's).
 */
export function orderFromMain(from: string, chatId: string): void {
  if (!isWatchTurn(from) || state().orders.includes(chatId)) return
  state().orders.push(chatId)
  save()
}

export function forgetWatchTurnsForTests(): void {
  kept = null
}

const MAX_SCRIPT = 400_000
/** The branch checked out in a folder, read from its .git; null when that cannot be told. */
export function branchIn(dir: string): string | null {
  try {
    for (let d = dir; ; d = dirname(d)) {
      const git = join(d, '.git')
      if (existsSync(git)) {
        const own = statSync(git).isDirectory() ? git : resolve(d, readFileSync(git, 'utf8').replace(/^gitdir:\s*/, '').trim())
        return /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(join(own, 'HEAD'), 'utf8'))?.[1] ?? null
      }
      if (dirname(d) === d) return null
    }
  } catch {
    return null
  }
}

/** The start of a file, never the whole of a big program. */
const readScript = (since: number) => (path: string): ReturnType<ActEnv['read']> => {
  let fd: number | null = null
  try {
    const st = statSync(path)
    if (!st.isFile()) return null
    fd = openSync(path, 'r')
    const buf = Buffer.alloc(Math.min(st.size, MAX_SCRIPT))
    const n = readSync(fd, buf, 0, buf.length, 0)
    return {
      text: buf.toString('utf8', 0, n),
      fresh: Math.max(st.mtimeMs, st.birthtimeMs) >= since,
      ...(st.size > MAX_SCRIPT ? { cut: true } : {})
    }
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** What this command would do that a Watch message does not allow, or null. */
export function watchActOf(chatId: string, command: string, cwd: string | undefined): WatchAct | null {
  const since = state().turns[chatId] ?? 0
  try {
    return watchActIn(command.replace(/(^|[\s=:'"])~(?=\/)/g, `$1${homedir()}`), {
      dir: cwd && isAbsolute(cwd) ? cwd : homedir(),
      branch: branchIn,
      read: readScript(since)
    }, { HOME: homedir() })
  } catch {
    // Never read as harmless because reading it failed.
    return UNREAD
  }
}

/**
 * Another program's tool that merges, ships or deletes, by its name. Superagent's own routine tools
 * ask in themselves (watch-ask.ts); its browser is a limit: a click says nothing of what it presses.
 */
export function watchToolAct(toolName: string): WatchAct | null {
  if (toolName === 'RemoteTrigger') return 'starts another agent'
  if (!toolName.startsWith('mcp__') || toolName.startsWith('mcp__cove-browser__')) return null
  const name = toolName.slice(toolName.indexOf('__', 5) + 2)
  if (/^(?:get|list|read|search|describe|show|find)(?![a-z])/i.test(name)) return null
  if (/merge/i.test(name)) return 'merges'
  if (/deploy|release|publish|promote|rollback/i.test(name)) return 'releases or deploys'
  if (/push/i.test(name)) return 'pushes to a main branch'
  return /delete|remove|drop|truncate|destroy/i.test(name) ? 'deletes' : null
}

export const watchWhy = (act: WatchAct): string =>
  act === UNREAD
    ? 'A message from your Apple Watch started this work, and Superagent cannot tell what this command does. A Watch message is never a go to release, merge or delete, so it asks you here.'
    : `A message from your Apple Watch started this work, and it ${act}. A Watch message is never a go for that, so it asks you here, each time.`
/** In front of a command on its card, so it is there on every screen that shows one. */
export const WATCH_CARD_LINE = '# Started from your Apple Watch: this needs your yes here.\n'
export const WATCH_DENY_REASON =
  'Blocked by Superagent: an Apple Watch message started this turn, which is never a go for a release, deploy, merge, ' +
  'push to a main branch, deletion, routine, another agent or a command that cannot be checked, and the person did not approve this one. Do not retry it or do it another way. ' +
  'Say plainly what you were about to do and let them decide on their iPhone or Mac.'
