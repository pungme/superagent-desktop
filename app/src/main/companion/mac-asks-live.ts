import { z } from 'zod'
import { MacAsks, type MacAskEnd, type MacAskPut } from './mac-asks'
import {
  cleanupAnswerOf,
  cleanupAskWords,
  closeAskWords,
  deleteAskWords,
  oldAgentsAskWords,
  type WireMacAsk
} from '../../shared/mac-asks'
import type { CleanupCard } from '../../shared/cleanup-agent'
import type { ConductorCleanupProposal } from '../../shared/conductor-cleanup'
import type { RpcErrorCode } from '../../shared/companion-protocol'
import type { OneChoice, OneLook, OneResult } from '../conductor-bulk-flow'
import { WorkUnread } from '../work-mark'

/** What the questions are about, handed in by index.ts; faked in the tests. */
export interface MacAskDeps {
  /** What closing it would leave behind, in the Mac's own words; `mark` changes with the work itself. */
  held: (
    workspaceId: string,
    chatId: string
  ) => Promise<{
    mark: string
    words: { title: string; detail: string; keep: string; close: string }
  } | null>
  isAgent: (workspaceId: string, chatId: string) => boolean
  close: (workspaceId: string, chatId: string) => void
  keepOpen: (workspaceId: string, chatId: string) => Promise<void>
  deleteOne: (workspaceId: string, chatId: string, choice?: OneChoice) => Promise<OneResult>
  /** What a delete would meet now. Never deletes, and shows nothing on the Mac. */
  lookOne: (workspaceId: string, chatId: string) => Promise<OneLook>
  /** Its branch as it is now: another commit is other work than the person was asked about. Throws when unreadable. */
  workMark: (chatId: string) => Promise<string>
  cleanupCard: () => CleanupCard | null
  answerCleanup: (a: unknown) => Promise<{ text: string }>
  oldAgents: () => ConductorCleanupProposal | null
  answerOldAgents: (choice: 'now' | 'keep', shown?: string[]) => Promise<unknown>
  setDays: (days: number) => Promise<unknown>
}

let deps: MacAskDeps | null = null
let tell: (asks: WireMacAsk[]) => void = () => {}
const asks = new MacAsks((a) => tell(a))

/** Long work (merging, deleting) goes on by itself; the phone hears how it ended when that is soon. */
const SOON_MS = 10_000
const soon = <T>(p: Promise<T>, late: T): Promise<T> =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(late), SOON_MS).unref?.())])

const CHANGED = 'Its work changed since you were asked, so nothing was done.'
const UNREAD =
  'Your Mac could not read its work just now, so nothing was done. Try again in a moment.'
/** Work that cannot be read counts as changed: nothing is done, and the phone is told so. */
const readable = (e: unknown): MacAskEnd => {
  if (e instanceof WorkUnread) return { text: UNREAD }
  throw e
}

async function closePut(ws: string, chatId: string): Promise<MacAskPut | null> {
  const d = deps!
  const held = await d.held(ws, chatId)
  if (!held) return null
  return {
    words: closeAskWords(ws, held.words),
    act: async (button): Promise<MacAskEnd> => {
      if (button === 'keep') {
        await d.keepOpen(ws, chatId)
        return {}
      }
      let now: Awaited<ReturnType<typeof d.held>>
      try {
        now = await d.held(ws, chatId)
      } catch (e) {
        return readable(e)
      }
      if (now && now.mark !== held.mark) {
        const next = await closePut(ws, chatId).catch(() => null)
        return next
          ? { text: `${CHANGED} This is how it is now.`, next }
          : { text: `${CHANGED} Close it again if you still want to.` }
      }
      if (!d.isAgent(ws, chatId)) return { text: 'That agent is gone already.' }
      d.close(ws, chatId)
      return { text: 'Closed. Its folder and branch are still there.' }
    }
  }
}

/** "What should happen to them?", for the work as `mark` has it. */
function choosePut(
  ws: string,
  chatId: string,
  mark: string,
  c: Extract<OneResult, { kind: 'choose' }>,
  mergeFailed?: string
): MacAskPut {
  const d = deps!
  return {
    words: deleteAskWords(ws, c, mergeFailed),
    act: async (button) => {
      try {
        if ((await d.workMark(chatId)) !== mark) return await askAgain(ws, chatId)
        // Landed on main meanwhile: its own folder looks the same, what was asked is not true any more.
        const now = await d.lookOne(ws, chatId)
        if (now.kind !== 'choose' || now.unmerged !== c.unmerged || now.branch !== c.branch)
          return await askAgain(ws, chatId)
      } catch (e) {
        return readable(e)
      }
      const done = await d.deleteOne(ws, chatId, button as OneChoice)
      if (done.kind === 'choose') return askAgain(ws, chatId).catch(readable)
      // As on the Mac: the question stays up, without the merge that did not work.
      if (done.kind === 'failed' && button === 'merge')
        return askAgain(ws, chatId, done.why).catch(() => ({ text: done.why }))
      return deleteEnd(done)
    }
  }
}

/** Nothing was deleted: the question as it reads now, or what is true. Only looks, whatever it finds. */
async function askAgain(ws: string, chatId: string, mergeFailed?: string): Promise<MacAskEnd> {
  const d = deps!
  // The mark first: a change between the two reads makes the next answer ask once more.
  const mark = await d.workMark(chatId)
  const now = await d.lookOne(ws, chatId)
  const why = mergeFailed ?? CHANGED
  switch (now.kind) {
    case 'choose':
      return {
        ...(mergeFailed ? {} : { text: `${CHANGED} This is how it is now.` }),
        next: choosePut(ws, chatId, mark, now, mergeFailed)
      }
    case 'clear':
      return {
        text: `${why} Nothing in it would be lost now: delete it again if you still want to.`
      }
    case 'holds':
      return { text: `${why} It holds something to look at first: delete it again to see it.` }
    default:
      return deleteEnd(now)
  }
}

function deleteEnd(r: Exclude<OneResult, { kind: 'choose' }>): MacAskEnd {
  switch (r.kind) {
    case 'started':
    case 'asked':
      return {} // the phones hear of both by themselves: the Undo line, or the delete confirmation
    case 'running':
      return { text: 'It is running: stop it first, then delete it.' }
    case 'gone':
      return { text: 'That agent is gone already.' }
    case 'failed':
      return { text: r.why }
  }
}

/** The person tapped Delete: this may delete at once, as on the Mac, when nothing would be lost. */
async function openDelete(ws: string, chatId: string): Promise<MacAskEnd> {
  const d = deps!
  const mark = await d.workMark(chatId).catch(() => null)
  const r = await d.deleteOne(ws, chatId)
  if (r.kind !== 'choose') return deleteEnd(r)
  return mark === null ? { text: UNREAD } : { next: choosePut(ws, chatId, mark, r) }
}

/** Closed at once when nothing is held. */
async function openClose(ws: string, chatId: string): Promise<MacAskEnd> {
  const next = await closePut(ws, chatId)
  if (next) return { next }
  deps!.close(ws, chatId)
  return {}
}

function cleanupPut(): MacAskPut | null {
  const card = deps!.cleanupCard()
  if (!card) return null
  return {
    words: cleanupAskWords(card),
    act: async (button, ids) => {
      const a = cleanupAnswerOf(card, button, ids)
      if (!a) return {}
      const r = await soon(deps!.answerCleanup(a), {
        text: 'On it. Your Mac says in the chat what it freed.'
      })
      return r.text ? { text: r.text } : {}
    }
  }
}

function oldAgentsPut(): MacAskPut | null {
  const p = deps!.oldAgents()
  if (!p) return null
  return {
    words: oldAgentsAskWords(p),
    act: async (button) => {
      if (button.startsWith('days:')) await soon(deps!.setDays(Number(button.slice(5))), null)
      else if (button === 'keep') await deps!.answerOldAgents('keep')
      else {
        // Only what this question was about, also when more are due by now.
        await soon(
          deps!.answerOldAgents(
            'now',
            p.items.map((i) => i.chatId)
          ),
          null
        )
        return { text: 'Cleaning up old agents.' }
      }
      return {}
    }
  }
}

/** Returns what every phone is told by, and hears it again when a source changed. */
export function linkMacAsks(d: MacAskDeps, phones: (asks: WireMacAsk[]) => void): void {
  deps = d
  tell = phones
  asks.source('clean-up', cleanupPut)
  asks.source('old-agents', oldAgentsPut)
}
export const macAsksChanged = (source: 'clean-up' | 'old-agents'): void => {
  if (deps) asks.changed(source)
}
export const openMacAsks = (): WireMacAsk[] => asks.current()

const id = z.string().min(1).max(200)
const openParams = z.object({ kind: z.enum(['close', 'delete']), workspaceId: id, chatId: id })
const answerParams = z.object({ id, button: id, ids: z.array(id).max(200).default([]) })

type Res =
  { ok: true; result?: unknown } | { ok: false; error: { code: RpcErrorCode; message: string } }
const no = (code: RpcErrorCode, message: string): Res => ({ ok: false, error: { code, message } })

export const isMacAskMethod = (m: string): boolean => m === 'macAsk.open' || m === 'macAsk.answer'

/** `deviceId`: the phone whose connection this came over, after its hello. Never what a frame says. */
export async function handleMacAskRpc(
  deviceId: string,
  method: string,
  params: unknown
): Promise<Res> {
  if (!deps) return no('unavailable', 'Your Mac is still starting. Try again in a moment.')
  if (method === 'macAsk.open') {
    const p = openParams.safeParse(params)
    if (!p.success) return no('bad-params', p.error.message)
    const { kind, workspaceId, chatId } = p.data
    if (!deps.isAgent(workspaceId, chatId)) return no('not-found', 'That agent is gone already.')
    const end = await (kind === 'close' ? openClose : openDelete)(workspaceId, chatId).catch(
      readable
    )
    return {
      ok: true,
      result: {
        ...(end.text ? { text: end.text } : {}),
        ...(end.next ? { ask: asks.open(deviceId, end.next) } : {})
      }
    }
  }
  const p = answerParams.safeParse(params)
  if (!p.success) return no('bad-params', p.error.message)
  const r = await asks.answer(deviceId, p.data.id, p.data.button, p.data.ids)
  if (r === 'gone')
    return no('gone', 'That question is no longer open. Nothing was changed from here.')
  if (r === 'bad') return no('bad-params', 'That is not an answer to this question.')
  return { ok: true, result: r }
}
