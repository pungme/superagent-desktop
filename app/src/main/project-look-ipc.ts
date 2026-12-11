/**
 * Electron side of a project's name and icon (main/project-look.ts is the logic, shared/project-look.ts
 * the rules and words): the store-backed deps, the announcement every change makes (windows, phones,
 * the receipt line in the chat that asked), the sheet's IPC, and pictures from disk or drawn badges.
 */
import { BrowserWindow, dialog, ipcMain, nativeImage } from 'electron'
import { extname } from 'path'
import { getWorkspace, kvDel, kvGet, kvSet, renameWorkspace } from './store'
import {
  changeProjectLook,
  currentLook,
  undoProjectLook,
  type LookChange,
  type LookDeps,
  type LookResult
} from './project-look'
import { badgeDrawArgs, checkBadge, drawBadgePng, type BadgeSpec } from '../shared/project-look'
import { okIconPng } from '../shared/project-icon-suggest'
import { broadcastToWindows } from './util'
import { detectProjectIcon, type DetectedIcon } from './project-icon'

export const storeLookDeps: LookDeps = {
  workspace: (id) => getWorkspace(id),
  setName: (id, name) => void renameWorkspace(id, name),
  kvGet,
  kvSet,
  kvDel
}

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'ico', 'icns', 'svg', 'tiff', 'bmp']

/** A picture file on disk as the stored PNG (at most 256px), or null. SVG and others go through Quick Look. */
export async function imageFileToPng(path: string): Promise<string | null> {
  const ext = extname(path).slice(1).toLowerCase()
  if (!IMAGE_EXTENSIONS.includes(ext)) return null
  try {
    let img = ext === 'svg' ? nativeImage.createEmpty() : nativeImage.createFromPath(path)
    if (img.isEmpty() && process.platform === 'darwin')
      img = await nativeImage.createThumbnailFromPath(path, { width: 256, height: 256 })
    if (img.isEmpty()) return null
    const { width, height } = img.getSize()
    if (Math.max(width, height) > 256)
      img = width >= height ? img.resize({ width: 256, quality: 'best' }) : img.resize({ height: 256, quality: 'best' })
    const uri = `data:image/png;base64,${img.toPNG().toString('base64')}`
    return okIconPng(uri) ? uri : null
  } catch {
    return null
  }
}

/** Main has no canvas: a window of the app draws the badge (the same function the sheet uses). */
export async function renderBadge(badge: BadgeSpec): Promise<string | null> {
  const { isDotWindow } = await import('./dot')
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && !isDotWindow(w))
  if (!win) return null
  try {
    const src = `(${drawBadgePng.toString()})(${JSON.stringify(badgeDrawArgs(badge))}, 256)`
    const uri = (await win.webContents.executeJavaScript(src, true)) as unknown
    return okIconPng(uri) ? uri : null
  } catch {
    return null
  }
}

/** Puts a quiet line in a chat (and on the phone), like the Conductor's receipts. */
function notice(chatId: string, text: string): void {
  broadcastToWindows('chat:notice', { chatId, text })
  void import('./companion/log').then(({ record }) => record(chatId, { kind: 'notice', text })).catch(() => {})
}

/** Every change ends here: the sidebar, headers and the Conductor's card now, the phone too. */
export function announceLook(res: LookResult, chatId?: string | null): void {
  if (!res.ok || !res.line) return
  const ws = getWorkspace(res.id)
  broadcastToWindows('project:look-changed', {
    workspaceId: res.id,
    path: ws?.path ?? '',
    icon: res.after.icon,
    name: res.after.name
  })
  broadcastToWindows('projects:changed', {})
  void import('./companion')
    .then(({ pushChats, pushTree }) => {
      pushTree()
      pushChats()
    })
    .catch(() => {})
  if (chatId) notice(chatId, res.line)
}

export function setProjectLook(id: string, change: LookChange, chatId?: string | null): LookResult {
  const res = changeProjectLook(storeLookDeps, id, change)
  announceLook(res, chatId)
  return res
}

export function undoLook(id: string, chatId?: string | null): LookResult {
  const res = undoProjectLook(storeLookDeps, id)
  announceLook(res, chatId)
  return res
}

const brief = (r: LookResult): unknown =>
  r.ok ? { ok: true, line: r.line, name: r.after.name, icon: r.after.icon } : { ok: false, why: r.why }

/** The sheet's IPC (renderer/src/components/ProjectLookSheet.tsx). */
export function registerProjectLookIpc(): void {
  ipcMain.handle('project:look-get', (_e, id: unknown) => {
    if (typeof id !== 'string') return null
    const look = currentLook(storeLookDeps, id)
    if (!look) return null
    // What "Folder's own" will show: the kept detection when there is one, else a fresh look.
    let detected: DetectedIcon | null = null
    try {
      const kept = kvGet(`iconDetected:${look.path}`)
      detected = kept ? (JSON.parse(kept) as { icon: DetectedIcon | null }).icon : detectProjectIcon(look.path)
    } catch {
      detected = null
    }
    return { ...look, detected }
  })
  ipcMain.handle('project:look-set', (_e, id: unknown, raw: unknown) => {
    if (typeof id !== 'string' || !raw || typeof raw !== 'object') return { ok: false, why: 'Nothing to change.' }
    const c = raw as { name?: unknown; icon?: unknown }
    const change: LookChange = {}
    if (c.name === null || typeof c.name === 'string') change.name = c.name
    if (c.icon === null || typeof c.icon === 'string') change.icon = c.icon
    return brief(setProjectLook(id, change))
  })
  ipcMain.handle('project:look-undo', (_e, id: unknown) =>
    typeof id === 'string' ? brief(undoLook(id)) : { ok: false, why: 'No project.' }
  )
  // A picture from disk, for the sheet to preview before Save: never stored here.
  ipcMain.handle('project:look-pick', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return null
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose a picture for the project',
      filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }],
      properties: ['openFile']
    })
    if (res.canceled || !res.filePaths[0]) return null
    return (await imageFileToPng(res.filePaths[0])) ?? { error: 'That file could not be read as a picture.' }
  })
  // A file dropped on the sheet whose bytes the window could not draw itself (HEIC, ICNS…).
  ipcMain.handle('project:look-file', async (_e, path: unknown) =>
    typeof path === 'string' ? imageFileToPng(path) : null
  )
}

/** For the agents' tools: an icon from what they asked, or why not. */
export async function iconFromRequest(req: {
  image?: string
  emoji?: string
  letters?: string
  color?: string
}): Promise<{ ok: true; png: string } | { ok: false; why: string }> {
  if (req.image) {
    if (!req.image.startsWith('/')) return { ok: false, why: 'Give the picture as an absolute path on this Mac.' }
    const png = await imageFileToPng(req.image)
    return png ? { ok: true, png } : { ok: false, why: `${req.image} could not be read as a picture (png, jpg, svg, gif, webp, heic, icns).` }
  }
  const spec: Partial<BadgeSpec> = req.emoji
    ? { kind: 'emoji', text: req.emoji, color: req.color }
    : { kind: 'letters', text: req.letters, color: req.color }
  const checked = checkBadge(spec)
  if (!checked.ok) return checked
  const png = await renderBadge(checked.badge)
  return png ? { ok: true, png } : { ok: false, why: 'No Superagent window is open to draw the badge in.' }
}
