import { z } from 'zod'
import { nativeImage } from 'electron'
import {
  DEFAULT_SPACE_ID,
  DESKTOP_WORKSPACE_ID,
  activeSpaceId,
  assignSpace,
  createSpace,
  deleteSpace,
  getChat,
  getDb,
  getFullTree,
  getWorkspace,
  kvGet,
  listSpaces,
  renameSpace,
  moveChatToSpace
} from '../store'
import { markContextLost } from '../agent'
import { detectProjectIcon, iconKvKey } from '../project-icon'
import { distinctLetters, pickSpaceIcon, spaceColor } from '../../shared/space-icon'
import { broadcastToWindows } from '../util'
import { setFavorite } from '../favorites'
import type { WireSpace } from '../../shared/companion-protocol'

/**
 * The phone's side of workspaces (Spaces) and Favorites: list them, make, rename and delete one,
 * file a project or a chat under another, star a chat. The same store calls the Mac's own menus
 * make (store.ts, index.ts `chat:move-to-space`), so both sides always agree.
 *
 * The phone picks which workspace it shows for itself and keeps that on the phone: switching there
 * never moves the Mac's window (`active` is only the starting point for a phone that has no choice yet).
 */

const spaceName = z.object({ name: z.string().max(80).optional() })
const spaceRename = z.object({ id: z.string().min(1), name: z.string().min(1).max(80) })
const spaceId = z.object({ id: z.string().min(1) })
const spaceAssign = z.object({ workspaceId: z.string().min(1), spaceId: z.string().min(1) })
const chatSpace = z.object({ chatId: z.string().min(1), spaceId: z.string().min(1) })
const chatFav = z.object({ chatId: z.string().min(1), on: z.boolean() })

/** The circle is 22 pt on the phone (66 px at 3x): a picture is sent at this size, never dropped. */
const PHONE_ICON_PX = 96
/** What still goes over the link; a picture that cannot be made this small wears its letters. */
const MAX_ICON_URI = 60_000
const ICON_TTL_MS = 60_000
let iconCache: { at: number; key: string; icons: Map<string, WireSpace['icon']> } | null = null
const shrunk = new Map<string, string | null>()

/** A project picture as the phone gets it: small enough for the link (a person's own icon is a
 *  256 px PNG up to 300 KB, which used to be dropped, so the phone drew a blank circle). */
export function phoneIconUri(uri: string): string | null {
  if (uri.length <= 12_000) return uri
  if (shrunk.has(uri)) return shrunk.get(uri) ?? null
  let out: string | null = null
  try {
    const img = nativeImage.createFromDataURL(uri)
    if (!img.isEmpty()) {
      const { width, height } = img.getSize()
      const small =
        Math.max(width, height) > PHONE_ICON_PX
          ? img.resize(
              width >= height
                ? { width: PHONE_ICON_PX, quality: 'best' }
                : { height: PHONE_ICON_PX, quality: 'best' }
            )
          : img
      const png = `data:image/png;base64,${small.toPNG().toString('base64')}`
      out = png.length <= MAX_ICON_URI ? png : null
    }
  } catch {
    out = null
  }
  if (!out && uri.length <= MAX_ICON_URI) out = uri
  if (shrunk.size > 64) shrunk.clear()
  shrunk.set(uri, out)
  return out
}

/** The project's detected picture, from the Mac's own cache when it has one (the sidebar keeps it in
 *  kv `iconDetected:<path>`), so the phone wears what the Mac shows without walking the folder. */
function detectedPicture(path: string): string | null {
  try {
    const raw = kvGet(`iconDetected:${path}`)
    if (raw) {
      const kept = JSON.parse(raw) as { icon: { source: string; dataUri: string } | null }
      return kept.icon && kept.icon.source !== 'kind' ? kept.icon.dataUri : null
    }
  } catch {
    // found again below
  }
  try {
    const found = detectProjectIcon(path)
    return found && found.source !== 'kind' ? found.dataUri : null
  } catch {
    return null
  }
}

function iconsFor(spaces: { id: string; name: string }[]): Map<string, WireSpace['icon']> {
  const tree = getFullTree()
  const key = JSON.stringify([
    spaces.map((s) => [s.id, s.name]),
    tree.map((g) =>
      g.workspaces.map((w) => [
        w.id,
        w.spaceId,
        (kvGet(iconKvKey(w.id)) ?? '').slice(-64),
        (kvGet(`iconDetected:${w.path}`) ?? '').slice(-64)
      ])
    )
  ])
  if (iconCache && iconCache.key === key && Date.now() - iconCache.at < ICON_TTL_MS)
    return iconCache.icons
  const icons = new Map<string, WireSpace['icon']>()
  const letters = distinctLetters(spaces)
  for (const sp of spaces) {
    const pictures: (string | null)[] = []
    for (const g of tree)
      for (const w of g.workspaces) {
        if ((w.spaceId ?? DEFAULT_SPACE_ID) !== sp.id || w.kind !== 'app') continue
        pictures.push(kvGet(iconKvKey(w.id)) || detectedPicture(w.path))
      }
    // Picked from the full pictures, the same rule and inputs as the Mac's circle; only then shrunk.
    const icon = pickSpaceIcon(sp, pictures, null, letters.get(sp.id))
    if (icon.kind !== 'image') icons.set(sp.id, icon)
    else {
      const small = phoneIconUri(icon.dataUri)
      icons.set(
        sp.id,
        small
          ? { kind: 'image', dataUri: small }
          : {
              kind: 'letters',
              text: letters.get(sp.id) ?? sp.name.slice(0, 1).toUpperCase(),
              color: spaceColor(sp.name)
            }
      )
    }
  }
  iconCache = { at: Date.now(), key, icons }
  return icons
}

export function listSpacesWire(): { spaces: WireSpace[]; active: string } {
  const spaces = listSpaces()
  const icons = iconsFor(spaces)
  return {
    spaces: spaces.map((s) => ({
      id: s.id,
      name: s.name,
      position: s.position,
      icon: icons.get(s.id) ?? { kind: 'neutral' }
    })),
    active: activeSpaceId()
  }
}

type Done =
  | { ok: true; result?: unknown }
  | { ok: false; error: { code: 'bad-params' | 'not-found' | 'unavailable'; message: string } }
const fail = (code: 'bad-params' | 'not-found' | 'unavailable', message: string): Done => ({
  ok: false,
  error: { code, message }
})

/** Tell the Mac's windows and every phone that projects, chats or workspaces changed. */
async function changed(): Promise<void> {
  broadcastToWindows('projects:changed', {})
  broadcastToWindows('spaces:changed', {})
  // Loaded when used: the companion's index pulls in Electron's window code.
  const { pushChats, pushTree } = await import('./index')
  pushTree()
  pushChats()
}

export const SPACES_METHODS = [
  'spaces.list',
  'spaces.create',
  'spaces.rename',
  'spaces.delete',
  'spaces.assign',
  'chat.moveSpace',
  'chat.favorite'
] as const

/** Answers one of SPACES_METHODS, or null when the method is not one of them. */
export async function handleSpacesRpc(method: string, params: unknown): Promise<Done | null> {
  switch (method) {
    case 'spaces.list':
      return { ok: true, result: listSpacesWire() }
    case 'spaces.create': {
      const p = spaceName.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const id = createSpace(p.data.name ?? '')
      await changed()
      return { ok: true, result: { ...listSpacesWire(), id } }
    }
    case 'spaces.rename': {
      const p = spaceRename.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      if (!renameSpace(p.data.id, p.data.name)) return fail('not-found', 'no such workspace')
      await changed()
      return { ok: true, result: listSpacesWire() }
    }
    case 'spaces.delete': {
      const p = spaceId.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      if (!deleteSpace(p.data.id)) return fail('unavailable', 'the last workspace stays')
      await changed()
      return { ok: true, result: listSpacesWire() }
    }
    case 'spaces.assign': {
      const p = spaceAssign.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      if (!getWorkspace(p.data.workspaceId)) return fail('not-found', 'no such project')
      if (!assignSpace(p.data.workspaceId, p.data.spaceId))
        return fail('not-found', 'no such workspace')
      await changed()
      return { ok: true, result: listSpacesWire() }
    }
    case 'chat.moveSpace': {
      const p = chatSpace.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const chat = getChat(p.data.chatId)
      if (!chat) return fail('not-found', 'no such chat')
      const from = chat.workspaceId
      if (!moveChatToSpace(p.data.chatId, p.data.spaceId))
        return fail('unavailable', 'a chat on its own branch stays with its project')
      // The same as the Mac's menu: a running agent keeps running; one that left a project
      // starts over in the Chats folder, so what it knew of the project's session is dropped.
      if (from !== DESKTOP_WORKSPACE_ID) markContextLost(p.data.chatId)
      await changed()
      return { ok: true }
    }
    case 'chat.favorite': {
      const p = chatFav.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
      setFavorite(getDb(), p.data.chatId, p.data.on)
      await changed()
      return { ok: true }
    }
    default:
      return null
  }
}
