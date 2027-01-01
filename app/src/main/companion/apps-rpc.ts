import { z } from 'zod'
import type { AppsMethod, RpcErrorCode, WireAppList, WireAppSaved } from '../../shared/companion-protocol'
import { isAppId } from '../../shared/user-apps'
import { isInboxApp } from '../../shared/inbox'
import { isMeetingsApp } from '../../shared/meetings'
import { getDb } from '../store'
import { allAppRows, appRow, type AppRow } from '../user-apps-store'
import { appFiles, appKeeps, appUnsaved, savePhoneChanges } from '../user-app-view'
import { MAX_PARTS, PART_CHARS, Parts, dataRev, wellFormed, filePiece, openAnswer, pageOf, pieceOf, readChanges } from './apps-core'
import type { RpcResult } from './rpc'

/**
 * "Your apps" on the phone (docs/agent-notes/user-apps.md): the person's own apps, opened there in a
 * locked page of the phone's. Only what they have already: nothing here makes, adds, shares or
 * deletes one. An app somebody sent is not named to the phone, nor is anything of it.
 */
export const APPS_LEVEL: number = 1

const appId = z.string().refine(isAppId)
const hash = z.string().regex(/^[0-9a-f]{32}$/)
const openParams = z.object({ id: appId, files: z.array(hash).max(400).default([]), data: hash.optional() })
const stateParams = z.object({ id: appId })
const pieceParams = z.object({
  id: appId,
  /** Absent: what the app keeps. */
  path: z.string().min(1).max(1000).optional(),
  hash,
  offset: z.number().int().min(0).max(8 * 1024 * 1024)
})
const saveParams = z.object({
  id: appId,
  save: z.string().min(1).max(80),
  part: z.number().int().min(0),
  of: z.number().int().min(1).max(MAX_PARTS),
  text: z.string().max(PART_CHARS)
})

const fail = (code: RpcErrorCode, message: string): RpcResult => ({ ok: false, error: { code, message } })
const GONE = 'This agent is not on your Mac any more.'
const THEIRS = 'Somebody else made this agent. It opens only on your Mac.'
const DRAWN = 'Superagent shows this agent itself. It opens only on your Mac.'

/** One the phone may open. A row that does not say it is the person's own or ours is not. */
const own = (a: AppRow): boolean => a.origin === 'made' || a.origin === 'ours'
/** Inbox and Meetings: no page of theirs to show, and what they keep is not a page's to read or write. */
const drawn = (a: AppRow): boolean => isInboxApp(a) || isMeetingsApp(a)
const parts = new Parts()

function list(): WireAppList {
  const rows = allAppRows(getDb())
  const mine = rows.filter(own)
  return {
    apps: mine.filter((a) => !drawn(a)).map((a) => ({ id: a.id, name: a.name, icon: a.icon, color: a.color, spaceId: a.spaceId })),
    others: rows.length - mine.length
  }
}

/** The answer to one of these methods, or null when the method is another's. */
export async function appsRpc(method: string, params: unknown, phone: string): Promise<RpcResult | null> {
  if (!method.startsWith('apps.')) return null
  const m = method as AppsMethod
  if (m === 'apps.list') return { ok: true, result: list() }
  const schema = { 'apps.open': openParams, 'apps.state': stateParams, 'apps.piece': pieceParams, 'apps.save': saveParams }[m]
  if (!schema) return null
  const p = schema.safeParse(params)
  if (!p.success) return fail('bad-params', 'That request is not one this Mac knows.')
  const a = appRow(getDb(), p.data.id)
  if (!a) return fail('not-found', GONE)
  if (!own(a)) return fail('unavailable', THEIRS)
  if (drawn(a)) return fail('unavailable', DRAWN)
  const files = appFiles(a.id)

  if (m === 'apps.open' || m === 'apps.state') {
    const page = pageOf(a.id, files)
    if (page === 'empty') return fail('unavailable', 'This agent has nothing to show yet. Its agent is still building it.')
    if (page === 'big') return fail('unavailable', 'This agent’s page is too big to open: it can be 5 MB in all.')
    const data = wellFormed(appKeeps(a.id))
    if (m === 'apps.state')
      return { ok: true, result: { page: page.rev, data: dataRev(data), unsaved: appUnsaved(a.id) } }
    const o = p.data as z.infer<typeof openParams>
    return { ok: true, result: openAnswer(a.id, files, page, data, { files: o.files, data: o.data }) }
  }
  if (m === 'apps.piece') {
    const o = p.data as z.infer<typeof pieceParams>
    const piece = o.path
      ? filePiece(a.id, files, o.path, o.hash, o.offset)
      : pieceOf(Buffer.from(JSON.stringify(wellFormed(appKeeps(a.id)))), o.hash, o.offset)
    return { ok: true, result: piece ?? { changed: true } }
  }
  const o = p.data as z.infer<typeof saveParams>
  const text = parts.add(`${phone}:${a.id}`, o.save, o.part, o.of, o.text)
  if (text === null) return { ok: true, result: { again: true } satisfies WireAppSaved }
  if (text === 'more') return { ok: true, result: { more: true } satisfies WireAppSaved }
  const changes = readChanges(text)
  if (!changes) return fail('bad-params', 'That save cannot be read.')
  return { ok: true, result: (await savePhoneChanges(a.id, changes)) satisfies WireAppSaved }
}
