import { z } from 'zod'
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
import { distinctLetters, pickSpaceIcon } from '../../shared/space-icon'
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

/** A picture bigger than this is not sent in the list; the workspace wears its letters instead. */
const MAX_ICON_URI = 60_000
const ICON_TTL_MS = 60_000
let iconCache: { at: number; key: string; icons: Map<string, WireSpace['icon']> } | null = null

function iconsFor(spaces: { id: string; name: string }[]): Map<string, WireSpace['icon']> {
  const tree = getFullTree()
  const key = JSON.stringify([spaces.map((s) => [s.id, s.name]), tree.map((g) => g.workspaces.map((w) => [w.id, w.spaceId, kvGet(iconKvKey(w.id))?.length ?? 0]))])
  if (iconCache && iconCache.key === key && Date.now() - iconCache.at < ICON_TTL_MS) return iconCache.icons
  const icons = new Map<string, WireSpace['icon']>()
  const letters = distinctLetters(spaces)
  for (const sp of spaces) {
    const pictures: (string | null)[] = []
    for (const g of tree)
      for (const w of g.workspaces) {
        if ((w.spaceId ?? DEFAULT_SPACE_ID) !== sp.id || w.kind !== 'app') continue
        const override = kvGet(iconKvKey(w.id))
        let uri: string | null = null
        if (override) uri = override
        else {
          try {
            const found = detectProjectIcon(w.path)
            uri = found && found.source !== 'kind' ? found.dataUri : null
          } catch {
            uri = null
          }
        }
        pictures.push(uri && uri.length <= MAX_ICON_URI ? uri : null)
      }
    const icon = pickSpaceIcon(sp, pictures, null, letters.get(sp.id))
    icons.set(sp.id, icon.kind === 'image' && icon.dataUri.length > MAX_ICON_URI ? { kind: 'neutral' } : icon)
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

type Done = { ok: true; result?: unknown } | { ok: false; error: { code: 'bad-params' | 'not-found' | 'unavailable'; message: string } }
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
      if (!assignSpace(p.data.workspaceId, p.data.spaceId)) return fail('not-found', 'no such workspace')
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
