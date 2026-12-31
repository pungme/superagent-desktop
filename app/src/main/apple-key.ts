import { BrowserWindow, dialog, ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { existsSync, lstatSync, readFileSync, statSync } from 'fs'
import { basename, isAbsolute } from 'path'
import { AppleError, readP8, tryAppleKey, type AppleKey } from './app-store-connect'
import { appleKeyChanged, setAppleKeySource } from './builds'
import { onOwnKeyDeleted, ownKeys, ownKeysChanged, toTrash } from './keys'
import { trusted } from './logins'
import { getWorkspaceName, getWorkspacePath } from './store'
import { tidyValue, visible } from '../shared/keys'
import type {
  AppleConnectInput,
  AppleConnectResult,
  AppleKeysHere,
  AppleP8Result
} from '../shared/apple-key'

/**
 * Connecting a project's Builds page to App Store Connect. The .p8 file is chosen or dropped in the window,
 * but read here: the window gets its name and never its text. It is held in memory until Connect, tried
 * once at Apple, and kept in own-keys.vault (own-key-vault.ts), which no agent's tool
 * can list, name or use. Nothing here logs, and no answer or error carries any of the key.
 */

const P8_MAX = 16 * 1024
/** A file chosen and then forgotten is let go. */
const HELD_MS = 15 * 60_000

let held: { id: string; pem: string; path: string; timer: NodeJS.Timeout; gone: AbortController } | null = null
function letGo(): void {
  if (held) clearTimeout(held.timer)
  held?.gone.abort()
  held = null
}

export function takeP8(path: unknown): AppleP8Result {
  const no = (error: string): AppleP8Result => ({ ok: false, error })
  if (typeof path !== 'string' || !isAbsolute(path)) return no('That file could not be read.')
  let pem: string
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size > P8_MAX)
      return no('That is not an App Store Connect key. Its file ends in .p8.')
    pem = tidyValue(readFileSync(path, 'utf8'))
  } catch {
    return no('That file could not be read.')
  }
  if (!readP8(pem)) return no('That is not an App Store Connect key. Its file ends in .p8.')
  letGo()
  const id = randomUUID()
  const timer = setTimeout(letGo, HELD_MS)
  timer.unref?.()
  held = { id, pem, path, timer, gone: new AbortController() }
  const file = basename(path)
  // Apple names the file after the key; a second download is "AuthKey_X (1).p8".
  const keyId = /^AuthKey_([A-Z0-9]{6,20})\b/.exec(file)?.[1]
  return { ok: true, id, file: visible(file), ...(keyId ? { keyId } : {}) }
}

const PROBLEM: Record<AppleError['problem'], string> = {
  silent: 'App Store Connect didn’t answer, so nothing was saved. Try again.',
  refused:
    'Apple didn’t accept this key. Check that the Key ID and Issuer ID belong to this file, and that the key is active.',
  forbidden:
    'Apple knows this key, but it may not read builds. It needs the Developer role, and no agreement may be open in App Store Connect.',
  locked: 'The Keychain can’t be used just now, so nothing was saved.'
}

export async function connectApple(raw: AppleConnectInput): Promise<AppleConnectResult> {
  const no = (error: string, field?: 'file' | 'keyId' | 'issuerId'): AppleConnectResult => ({
    ok: false,
    error,
    ...(field ? { field } : {})
  })
  const workspaceId = String(raw?.workspaceId ?? '')
  if (!getWorkspacePath(workspaceId)) return no('This project is no longer there.')
  const mine = held
  if (!mine || mine.id !== raw.file) return no('Choose the key’s file again.', 'file')
  const keyId = String(raw.keyId ?? '').trim()
  const issuerId = String(raw.issuerId ?? '').trim()
  if (!/^[A-Z0-9]{6,20}$/.test(keyId)) return no('A Key ID looks like 2X9R4HXF34.', 'keyId')
  if (issuerId && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(issuerId))
    return no('An Issuer ID looks like 57246542-96fe-1a63-e053-0824d011072a.', 'issuerId')
  const key: AppleKey = { keyId, ...(issuerId ? { issuerId } : {}), pem: mine.pem }
  if (!ownKeys()) return no(PROBLEM.locked)
  try {
    await tryAppleKey(key, mine.gone.signal)
  } catch (e) {
    return no(PROBLEM[e instanceof AppleError ? e.problem : 'silent'])
  }
  // Cancelled, or another file chosen, while Apple was asked.
  if (held !== mine) return no('Choose the key’s file again.', 'file')
  try {
    const vault = ownKeys()
    if (!vault) return no(PROBLEM.locked)
    vault.putOwn(workspaceId, {
      keyId,
      ...(issuerId ? { issuerId } : {}),
      value: mine.pem
    })
  } catch {
    return no('The key could not be saved.')
  }
  letGo()
  const note = raw.trash === true ? await fileToTrash(mine.path, mine.pem) : undefined
  ownKeysChanged()
  appleKeyChanged(workspaceId)
  return { ok: true, ...(note ? { note } : {}) }
}

/** Moves the .p8 to the Trash; what to say when it is not there afterwards. */
async function fileToTrash(path: string, pem: string): Promise<string | undefined> {
  const file = `“${visible(basename(path))}”`
  const readable = 'Agents can still read it: move it to the Trash yourself.'
  let link: boolean
  try {
    link = lstatSync(path).isSymbolicLink()
  } catch {
    return `Connected, but ${file} is no longer where you chose it, so it was not moved to the Trash.`
  }
  // Moving the link would leave the key, and look as if it had gone.
  if (link)
    return `Connected, but ${file} is only a link, so nothing was moved to the Trash. The key’s real file is still on this Mac. ${readable}`
  await toTrash([path], [pem])
  return existsSync(path)
    ? `Connected, but ${file} could not be moved to the Trash. ${readable}`
    : undefined
}

/** Keys other projects have, so nobody needs the .p8 twice (Apple lets it be downloaded once), and this one's. */
export function keysHere(workspaceId: string): AppleKeysHere {
  const all = ownKeys()?.ownList() ?? []
  const now = all.find((k) => k.workspaceIds.includes(workspaceId))
  const offers = all
    .filter((k) => !k.workspaceIds.includes(workspaceId))
    .map((k) => ({
      id: k.id,
      projects: k.workspaceIds.flatMap((w) => getWorkspaceName(w) ?? [])
    }))
    .filter((k) => k.projects.length)
  return {
    offers,
    ...(now ? { now: { keyId: now.keyId, shared: now.workspaceIds.length > 1 } } : {})
  }
}

export function registerAppleKeyIpc(): void {
  setAppleKeySource((workspaceId) => {
    const vault = ownKeys()
    if (!vault) return 'locked'
    const k = vault.ownFor(workspaceId)
    return k
      ? { keyId: k.keyId, ...(k.issuerId ? { issuerId: k.issuerId } : {}), pem: k.value }
      : null
  })
  onOwnKeyDeleted((ids) => {
    for (const id of ids) appleKeyChanged(id)
  })
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R): void =>
    ipcMain.handle(channel, (e, ...args) => {
      if (!trusted(e)) throw new Error('not allowed')
      return fn(...(args as A))
    })
  ipcMain.handle('apple:choose', async (e): Promise<AppleP8Result | null> => {
    if (!trusted(e)) throw new Error('not allowed')
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender)!, {
      title: 'Choose the App Store Connect key',
      properties: ['openFile'],
      filters: [{ name: 'App Store Connect key', extensions: ['p8'] }]
    })
    return r.canceled || !r.filePaths[0] ? null : takeP8(r.filePaths[0])
  })
  handle('apple:take', (path: string) => takeP8(path))
  handle('apple:let-go', () => letGo())
  handle('apple:connect', (input: AppleConnectInput) => connectApple(input))
  handle('apple:offers', (workspaceId: string) => keysHere(String(workspaceId)))
  handle('apple:share', (workspaceId: string, id: string): AppleConnectResult => {
    try {
      if (!getWorkspacePath(workspaceId) || !ownKeys()?.shareOwn(String(id), workspaceId))
        return { ok: false, error: 'That key is no longer there.' }
    } catch {
      return { ok: false, error: 'It could not be saved.' }
    }
    ownKeysChanged()
    appleKeyChanged(workspaceId)
    return { ok: true }
  })
  handle('apple:disconnect', (workspaceId: string): boolean => {
    const vault = ownKeys()
    if (!vault) return false
    try {
      vault.dropOwnFor(workspaceId)
    } catch {
      return false
    }
    ownKeysChanged()
    appleKeyChanged(workspaceId)
    return true
  })
}
