/**
 * Moving an agent to another account on purpose: the Conductor's
 * `conductor_set_account`, and Superagent's own move when a worker ends on a limit message
 * and was not moved yet (there is no button for it: it happens by itself).
 *
 * The conversation goes on under the new account: every account's config folder
 * links back to ~/.claude/projects, so `claude --resume <id>` finds the transcript
 * whichever account resumes it (checked on 2026-11-29: projects -> ~/.claude/projects
 * in each claude-accounts/<id> folder). A token account uses ~/.claude itself.
 */
import {
  accountForChat,
  listAccounts,
  pickChatAccount,
  pinChatAccount,
  type Account
} from './accounts'
import { bestAccount, earliestReset, formatReset } from '../shared/account-limits'
import { broadcastToWindows } from './util'
import { getChatProvider } from './store'

export interface MoveResult {
  ok: boolean
  /** Where it went. */
  account?: { id: string; name: string }
  /** What happened to the run: restarted now, at its next turn, or the window does it. */
  how?: 'window' | 'restarted' | 'next-turn'
  /** The instruction it ended on was sent again. */
  resent?: boolean
  error?: string
}

/** An account of `provider` by id, name or who it signs in as ("campaigns@"). */
export function findAccount(list: Account[], wanted: string): Account | null {
  const w = wanted.trim().toLowerCase()
  if (!w) return null
  return (
    list.find((a) => a.id.toLowerCase() === w) ??
    list.find((a) => a.name.toLowerCase() === w) ??
    list.find((a) => a.name.toLowerCase().includes(w) || a.detail.toLowerCase().includes(w)) ??
    null
  )
}

/** Why there is nowhere to go, with the earliest reset. */
function allOut(list: Account[]): string {
  const at = earliestReset(list)
  return at
    ? `Every account is out of allowance; the first is free at ${formatReset(at)}.`
    : 'Every account is out of allowance.'
}

/**
 * Chats just moved with their cut-off message sent again. Their last words stay the limit line until the
 * agent speaks, and it counts as busy only once it has started: until then a second Move must not take it
 * for stuck, cut it and send the message twice (#725's review, 2026-12-28).
 */
const CARRYING_ON_MS = 15_000
const carryingOn = new Map<string, number>()
export const forgetCarryingOn = (): void => carryingOn.clear()

/**
 * It ended on the limit line (`ended`), or a message is held until a reset (`waits`), and nothing carries it
 * on yet. A move ends the wait it finds, so one that is there after a move is a new limit: the agent is stuck
 * again, however short ago it was moved, and the pick must send (it also ends that wait).
 */
const isStuck = (chatId: string, busy: boolean, ended: boolean, waits: boolean): boolean =>
  !busy && (waits || (ended && Date.now() - (carryingOn.get(chatId) ?? -Infinity) >= CARRYING_ON_MS))

/**
 * Put a chat on `target` (an account id or name, or 'best': the preferred account
 * while it has room, else the most headroom). From its next turn; if it ended on a
 * limit message (`resend`), the instruction it was given is sent again now.
 */
export async function moveChatToAccount(
  chatId: string,
  target: string,
  opts: {
    resend?: boolean
    busy?: boolean
    auto?: boolean
    /** The write goes through this: it throws when the move is no longer to be made. */
    atWrite?: <R>(write: () => R) => R
  } = {}
): Promise<MoveResult> {
  // Waited for first: from the look at the accounts to the restart nothing else can move it.
  const { applyAccountMove, endedOnLimit, resumeAtFor } = await import('./agent')
  const provider = getChatProvider(chatId)
  const list = listAccounts(provider)
  if (list.length < 2 && target !== 'best')
    return { ok: false, error: 'This agent has only one account.' }
  const current = accountForChat(provider, chatId)
  const to =
    target === 'best' || !target
      ? bestAccount(list, current.limitedUntil ? current.id : undefined) ?? null
      : findAccount(list, target)
  if (!to) return { ok: false, error: target === 'best' ? allOut(list) : `No account "${target}".` }
  // Superagent's own move (`auto`) is not the person's pick: it can go back up the order.
  const write = (): void =>
    opts.auto ? pinChatAccount(chatId, to.id) : pickChatAccount(chatId, to.id)
  if (opts.atWrite) opts.atWrite(write)
  else write()
  broadcastToWindows('accounts:changed')
  const waits = resumeAtFor(chatId) !== null
  const ended = opts.resend === undefined && (waits || endedOnLimit(chatId))
  const resend = opts.resend ?? isStuck(chatId, !!opts.busy, ended, waits)
  // Ended on the limit but moved a moment ago: it is starting, so it is treated as mid-turn, never cut.
  const how = applyAccountMove(chatId, to.id, resend, !!opts.busy || (ended && !resend))
  if (resend) carryingOn.set(chatId, Date.now())
  return { ok: true, account: { id: to.id, name: to.name }, how, resent: resend }
}

/**
 * Every agent in `chatIds` that is stuck on a limit (its account is out, or its last
 * turn ended on the limit message) goes to `target`, and the cut-off instruction is
 * sent again.
 */
export async function moveLimitedChats(
  chatIds: string[],
  target: string,
  isBusy: (chatId: string) => boolean
): Promise<{ moved: { chatId: string; account: string }[]; error?: string }> {
  const { endedOnLimit, resumeAtFor } = await import('./agent')
  const moved: { chatId: string; account: string }[] = []
  let error: string | undefined
  for (const chatId of chatIds) {
    let provider
    try {
      provider = getChatProvider(chatId)
    } catch {
      continue
    }
    // Working again: it carries on where it is, whatever its last words were.
    if (isBusy(chatId)) continue
    const on = accountForChat(provider, chatId)
    const waits = resumeAtFor(chatId) !== null
    const ended = waits || endedOnLimit(chatId)
    const stuck = isStuck(chatId, false, ended, waits)
    if (!stuck && (ended || !on.limitedUntil)) continue
    const r = await moveChatToAccount(chatId, target, { resend: stuck })
    if (r.ok && r.account) moved.push({ chatId, account: r.account.name })
    else if (!r.ok) error = r.error
  }
  return { moved, ...(error && !moved.length ? { error } : {}) }
}

/** The accounts an agent could run on, how full each is, and the best one. */
export function accountChoices(chatId: string): {
  current: string | null
  accounts: {
    id: string
    name: string
    detail: string
    limitedUntil: number | null
    usage: Account['usage']
    isDefault: boolean
    needsAuth: string | null
  }[]
  best: string | null
} {
  const provider = getChatProvider(chatId)
  const list = listAccounts(provider)
  const current = accountForChat(provider, chatId)
  return {
    current: current.id,
    accounts: list.map((a) => ({
      id: a.id,
      name: a.name,
      detail: a.detail,
      limitedUntil: a.limitedUntil,
      usage: a.usage,
      isDefault: a.isDefault,
      needsAuth: a.needsAuth
    })),
    best: bestAccount(list)?.id ?? null
  }
}
