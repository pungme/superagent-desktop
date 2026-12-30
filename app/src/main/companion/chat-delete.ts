import { copyUnchanged, mergeCopy, unkeptWork, type UnkeptWork } from '../chat-copy'
import { whileDeleting } from '../chat-stop'
import { saveIgnoredFiles, saveSuperagents } from '../close-guard-core'
import { keepErrorText } from '../../shared/keep-words'
import { inWorktree, worktreeProject } from '../../shared/worktree-path'
import type { ChatDeleteResult } from '../../shared/companion-protocol'

/**
 * Deleting a conversation from the phone. Its private copy of the project goes with it, so work in
 * there that was not kept is lost: the window asks Keep / Throw away / Cancel (state.ts removeChat),
 * and until 2026-12-26 the phone's delete just did it. The rule lives here, on the Mac, so that no
 * phone, however old, can lose work without the person having said so.
 *
 * Without Throw away, the copy goes only when its agent has exited, nothing is in it that is not in the
 * project, judged again right before, and its ignored files are saved the way the Conductor's clean-up
 * saves them. A copy another chat works in stays whatever is answered, so there is nothing to ask, to save
 * or to add to the project: only the conversation goes. Messages for the chat wait meanwhile (chat-stop.ts) and go on if it stays.
 */

/** What the person answered. 'ask': nothing yet, and this phone can put the question. */
export type ChangesAnswer = 'ask' | 'keep' | 'throw'

export interface ChatDeleteDeps {
  chat: (chatId: string) => { cwd?: string | null; title?: string | null } | null | undefined
  /** Another chat works in this copy too, or the Mac cannot tell: the copy stays (folder-use.ts). */
  shared: (chatId: string, cwd: string) => boolean
  /** Stop its agent. Resolves once it has exited; false when it would not in time. */
  stop: (chatId: string, why: string) => Promise<boolean>
  /** Delete the conversation and its copy (rpc.ts deleteChatFully). */
  remove: (chatId: string, why: string) => Promise<{ stays?: string }>
}

/** For a phone from before the question: it shows this as it is, and has deleted nothing. */
export const UNKEPT_OLD_PHONE =
  "This chat has changes you haven't kept, so it was not deleted. Update Superagent on this device to choose Keep or Throw away here, or delete it on the Mac."

const UNREADABLE =
  "The Mac couldn't read this chat's copy of the project, so it can't add its changes. Nothing was deleted."

const STILL_RUNNING =
  "This chat's agent has not stopped yet and may still be writing. Nothing was deleted. Try again in a moment."

const UNSAVED_IGNORED =
  "This chat's copy holds files that git ignores, such as settings or data, and the Mac couldn't save them to the project."

const baseGoneWords = (base: string): string =>
  `The branch this chat was started from, "${base}", no longer exists, so the Mac can't tell what is new in the chat or add it to the project.`

const WHY = 'phone: chat deleted'
const NONE: UnkeptWork = { state: 'none', repos: [] }

type Answer = ChatDeleteResult | { refused: string }

export async function deleteChatFromPhone(
  chatId: string,
  /** undefined: an older phone, which knows nothing of the question. */
  answer: ChangesAnswer | undefined,
  deps: ChatDeleteDeps
): Promise<Answer> {
  // A second tap, or the iPad beside the iPhone, while the first is still being kept.
  const r = await whileDeleting(chatId, () => decide(chatId, answer, deps))
  return r ?? { refused: 'This chat is already being deleted.' }
}

async function decide(
  chatId: string,
  answer: ChangesAnswer | undefined,
  deps: ChatDeleteDeps
): Promise<Answer> {
  // The copy that goes with the chat, read each time: an agent in the project folder gets its copy when it
  // first writes, and another chat may come to work in it.
  const copy = (): string | null => {
    const cwd = deps.chat(chatId)?.cwd
    return cwd && inWorktree(cwd) && !deps.shared(chatId, cwd) ? cwd : null
  }
  const look = async (): Promise<UnkeptWork> => {
    const cwd = copy()
    return cwd ? unkeptWork(worktreeProject(cwd), cwd) : NONE
  }
  const done = async (): Promise<Answer> => {
    const { stays: kept } = await deps.remove(chatId, WHY)
    return { deleted: true, ...(kept ? { stays: kept } : {}) }
  }
  /** Not deleted, in words. An older phone shows them only as an error. */
  const stays = (words: string): Answer =>
    answer === undefined ? { refused: words } : { deleted: false, notKept: words }
  const saveIgnored = async (): Promise<boolean> => {
    const cwd = copy()
    if (!cwd) return true
    const title = deps.chat(chatId)?.title ?? 'New chat'
    return saveIgnoredFiles({ cwd, projectPath: worktreeProject(cwd), title })
  }
  /** The last step before the copy goes: a move, so only once it is sure to go. */
  const saveSuperagent = async (): Promise<boolean> => {
    const cwd = copy()
    return !cwd || (await saveSuperagents(cwd, worktreeProject(cwd)))
  }
  if (answer === 'throw') return done()

  let work = await look()
  let why: string | undefined
  if (work.state === 'none') {
    if (!(await deps.stop(chatId, WHY))) return stays(STILL_RUNNING)
    const saved = await saveIgnored()
    work = await look()
    if (work.state === 'none' && saved && (await saveSuperagent())) return done()
    if (work.state === 'none') why = UNSAVED_IGNORED
  }
  if (answer !== 'keep') {
    if (work.baseGone) why = baseGoneWords(work.baseGone)
    if (answer === undefined) return { refused: UNKEPT_OLD_PHONE }
    const readable = work.state === 'changes'
    return { deleted: false, unkept: { readable, repos: work.repos, ...(why ? { why } : {}) } }
  }

  // Keep. Never merge from a copy git cannot vouch for: git would answer for the project around it.
  const cwd = copy()
  // Another chat came to work in it since: it stays, so there is nothing to keep.
  if (!cwd) return (await deps.stop(chatId, WHY)) ? done() : stays(STILL_RUNNING)
  if (why) return stays(`${UNSAVED_IGNORED} Nothing was deleted.`)
  if (work.state === 'unknown')
    return stays(
      work.baseGone ? `${baseGoneWords(work.baseGone)} Nothing was deleted.` : UNREADABLE
    )
  if (!(await deps.stop(chatId, WHY))) return stays(STILL_RUNNING)
  const title = deps.chat(chatId)?.title?.trim()
  const res = await mergeCopy(
    worktreeProject(cwd),
    cwd,
    title && title !== 'New chat' ? title : 'Keep chat changes',
    { cleanup: false }
  )
  if (!res.ok && res.reason === 'not-worktree')
    return stays("This chat's copy of the project is not on a branch.")
  // 'nothing': its commits are in the project already (squashed in, or taken from main).
  if (!res.ok && res.reason !== 'nothing') return stays(keepErrorText(res.reason, res.detail, res))
  const kept = `Its changes are in the project. ${UNSAVED_IGNORED} The chat was not deleted.`
  if (!(await saveIgnored())) return stays(kept)
  if (!(await copyUnchanged(cwd, res.tips ?? []))) return stays(keepErrorText('late'))
  if (!(await saveSuperagent())) return stays(kept)
  return done()
}
