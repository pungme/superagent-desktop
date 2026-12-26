import { mergeCopy, unkeptWork } from '../chat-copy'
import { keepErrorText } from '../../shared/keep-words'
import { inWorktree, worktreeProject } from '../../shared/worktree-path'
import type { ChatDeleteResult } from '../../shared/companion-protocol'

/**
 * Deleting a conversation from the phone. Its private copy of the project goes with it, so work in
 * there that was not kept is lost: the window asks Keep / Throw away / Cancel (state.ts removeChat),
 * and until 2026-12-26 the phone's delete just did it. The rule lives here, on the Mac, so that no
 * phone, however old, can lose work without the person having said so.
 */

/** What the person answered. 'ask': nothing yet, and this phone can put the question. */
export type ChangesAnswer = 'ask' | 'keep' | 'throw'

export interface ChatDeleteDeps {
  chat: (chatId: string) => { cwd?: string | null; title?: string | null } | null | undefined
  /** Stop its agent, so that nothing is written after the copy was judged. */
  stop: (chatId: string, why: string) => void
  /** Delete the conversation and its copy (rpc.ts deleteChatFully). */
  remove: (chatId: string, why: string) => Promise<unknown>
}

/** For a phone from before the question: it shows this as it is, and has deleted nothing. */
export const UNKEPT_OLD_PHONE =
  "This chat has changes you haven't kept, so it was not deleted. Update Superagent on this device to choose Keep or Throw away here, or delete it on the Mac."

const UNREADABLE =
  "The Mac couldn't read this chat's copy of the project, so it can't add its changes. Nothing was deleted."

const WHY = 'phone: chat deleted'
const busy = new Set<string>()

export async function deleteChatFromPhone(
  chatId: string,
  /** undefined: an older phone, which knows nothing of the question. */
  answer: ChangesAnswer | undefined,
  deps: ChatDeleteDeps
): Promise<ChatDeleteResult | { refused: string }> {
  // A second tap, or the iPad beside the iPhone, while the first is still being kept.
  if (busy.has(chatId)) return { refused: 'This chat is already being deleted.' }
  busy.add(chatId)
  try {
    return await decide(chatId, answer, deps)
  } finally {
    busy.delete(chatId)
  }
}

async function decide(
  chatId: string,
  answer: ChangesAnswer | undefined,
  deps: ChatDeleteDeps
): Promise<ChatDeleteResult | { refused: string }> {
  const chat = deps.chat(chatId)
  const cwd = chat?.cwd
  const done = async (): Promise<ChatDeleteResult> => {
    await deps.remove(chatId, WHY)
    return { deleted: true }
  }
  if (!cwd || !inWorktree(cwd) || answer === 'throw') return done()

  const project = worktreeProject(cwd)
  let work = await unkeptWork(project, cwd)
  if (work.state === 'none') {
    // A running agent may have written since: stop it, then look once more before the copy goes.
    deps.stop(chatId, WHY)
    work = await unkeptWork(project, cwd)
    if (work.state === 'none') return done()
  }
  if (answer === undefined) return { refused: UNKEPT_OLD_PHONE }
  if (answer === 'ask')
    return { deleted: false, unkept: { readable: work.state === 'changes', repos: work.repos } }

  // Keep. Never merge from a copy git cannot vouch for: git would answer for the project around it.
  if (work.state === 'unknown') return { deleted: false, notKept: UNREADABLE }
  deps.stop(chatId, WHY)
  const title = chat?.title?.trim()
  const res = await mergeCopy(
    project,
    cwd,
    title && title !== 'New chat' ? title : 'Keep chat changes'
  )
  // 'nothing': its commits are in the project already (squashed in, or taken from main).
  if (res.ok || res.reason === 'nothing') return done()
  if (res.reason === 'not-worktree')
    return { deleted: false, notKept: "This chat's copy of the project is not on a branch." }
  return { deleted: false, notKept: keepErrorText(res.reason, res.detail, res) }
}
