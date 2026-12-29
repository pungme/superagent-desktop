import { createHash } from 'crypto'
import { z } from 'zod'
import type { RpcErrorCode, WireLibraryPrompt } from '../../shared/companion-protocol'
import {
  MAX_NAME,
  MAX_PROMPTS,
  MAX_TEXT,
  blanksIn,
  promptProblem,
  suggestName,
  tidyText,
  type LibraryPrompt
} from '../../shared/prompt-library'
import {
  getPrompt,
  listPrompts,
  notePromptUsed,
  removePrompts,
  restoreExamples,
  restorePrompts,
  savePrompt
} from '../prompt-library'

/**
 * The prompt library for the phone (`promptLibrary: 1` in WireMachine): `prompts.*`, each one over
 * a function of main/prompt-library.ts. A phone names a prompt by its id and nothing else, and the
 * store puts its own prefix before every id, so nothing outside the library can be read or written
 * from here. Its shape on the wire is WireLibraryPrompt.
 */

/** The most prompts a phone is sent, and the size of library it may still add to. */
export { MAX_PROMPTS }
/** A list is one frame, and both relays drop one over 2 MB. */
export const LIST_BYTES = 300_000
/** What of a long prompt the list carries; the phone asks `prompts.get` for the whole. */
export const HEAD = 4000
const HEAD_FULL_LIST = 160
const MAX_BLANKS = 100
/** Deleted from a phone and not yet brought back. Kept here, so Undo never writes a phone's own row. */
const UNDO_KEEP = 200
const deleted = new Map<string, LibraryPrompt>()

const id = z.string().regex(/^[\w-]{1,100}$/)
const byId = z.object({ id })
const listParams = z.object({ have: z.string().max(100).optional() })
const saveParams = z.object({
  id: id.optional(),
  name: z.string().max(2000),
  // Over MAX_TEXT is refused below, in words for the person.
  text: z.string().max(MAX_TEXT * 2),
  /** An edit: the `updatedAt` of the version the person started from. */
  base: z.number().optional()
})

export type LibraryRpcResult =
  { ok: true; result: unknown } | { ok: false; error: { code: RpcErrorCode; message: string } }

const fail = (code: RpcErrorCode, message: string): LibraryRpcResult => ({
  ok: false,
  error: { code, message }
})

/** The start of a text, never half an emoji. */
function head(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}

function wire(p: LibraryPrompt, max = Infinity): WireLibraryPrompt {
  const text = head(p.text, max)
  const cut = text.length < p.text.length
  // The whole prompt's blanks come with the whole prompt.
  const blanks = cut ? [] : [...new Set(blanksIn(p.text).map((b) => b.raw))].slice(0, MAX_BLANKS)
  return {
    id: p.id,
    name: p.name,
    text,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    ...(p.usedAt ? { usedAt: p.usedAt } : {}),
    ...(p.example ? { example: true as const } : {}),
    ...(cut ? { cut: true as const, length: p.text.length } : {}),
    ...(blanks.length ? { blanks } : {})
  }
}

/** The library as it stands, in a few letters: a phone that holds this version is sent nothing. */
export function libraryRev(list: readonly LibraryPrompt[] = listPrompts()): string {
  const h = createHash('sha256')
  for (const p of list) h.update(JSON.stringify([p.id, p.updatedAt, p.usedAt ?? 0, p.name]))
  return h.digest('hex').slice(0, 16)
}

function list(have: string | undefined): unknown {
  const all = listPrompts()
  const rev = libraryRev(all)
  if (have === rev) return { rev, same: true }
  let left = LIST_BYTES
  const prompts = all.slice(0, MAX_PROMPTS).map((p) => {
    let w = wire(p, HEAD)
    if (Buffer.byteLength(JSON.stringify(w)) > left) w = wire(p, HEAD_FULL_LIST)
    left -= Buffer.byteLength(JSON.stringify(w))
    return w
  })
  return { rev, prompts, total: all.length }
}

function save(p: z.infer<typeof saveParams>): LibraryRpcResult {
  const text = tidyText(p.text)
  const problem = promptProblem({ name: '', text })
  if (problem) return fail('bad-params', problem)
  if (p.id) {
    const now = getPrompt(p.id)
    // Deleted on the Mac meanwhile: said, never quietly made again.
    if (!now) return { ok: true, result: { gone: true } }
    if (p.base !== now.updatedAt) {
      // The same edit sent twice (its answer was lost) is saved already.
      const name = p.name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) || suggestName(text)
      if (now.text === text && now.name === name) return { ok: true, result: { prompt: wire(now) } }
      return { ok: true, result: { conflict: wire(now) } }
    }
  } else if (listPrompts().length >= MAX_PROMPTS) {
    return fail(
      'unavailable',
      `The library is full (${MAX_PROMPTS.toLocaleString('en-US')} prompts). Delete some first.`
    )
  }
  const r = savePrompt({ id: p.id, name: p.name, text })
  if (!r.ok) return fail('bad-params', r.error)
  return {
    ok: true,
    result: {
      prompt: wire(r.prompt),
      ...(r.existed ? { existed: true } : {})
    }
  }
}

export function libraryRpc(method: string, params: unknown): LibraryRpcResult {
  if (method === 'prompts.list') {
    const p = listParams.safeParse(params ?? {})
    return p.success ? { ok: true, result: list(p.data.have) } : fail('bad-params', p.error.message)
  }
  if (method === 'prompts.save') {
    const p = saveParams.safeParse(params)
    return p.success ? save(p.data) : fail('bad-params', p.error.message)
  }
  if (method === 'prompts.examples') {
    restoreExamples()
    return { ok: true, result: {} }
  }
  const p = byId.safeParse(params)
  if (!p.success) return fail('bad-params', p.error.message)
  switch (method) {
    case 'prompts.get': {
      const found = getPrompt(p.data.id)
      return found ? { ok: true, result: wire(found) } : fail('not-found', 'no such prompt')
    }
    case 'prompts.remove': {
      for (const gone of removePrompts([p.data.id])) {
        deleted.set(gone.id, gone)
        if (deleted.size > UNDO_KEEP) deleted.delete(deleted.keys().next().value!)
      }
      return { ok: true, result: {} }
    }
    case 'prompts.restore': {
      const back = deleted.get(p.data.id)
      if (back) restorePrompts([back])
      deleted.delete(p.data.id)
      const now = getPrompt(p.data.id)
      // The Mac was restarted since: the phone may still hold the words and save them as new.
      return now
        ? { ok: true, result: { prompt: wire(now) } }
        : fail('gone', 'This prompt cannot be brought back any more.')
    }
    case 'prompts.used':
      notePromptUsed(p.data.id)
      return { ok: true, result: {} }
    default:
      return fail('bad-params', `unknown method ${method}`)
  }
}
