import { UPLOAD_TOOL } from '../shared/approval-words'
import { realish } from './real-path'

/**
 * What the approval card says about browser_upload_file, and holding the upload to it.
 *
 * The card is written from the page as it is when the person is asked: its site, the button that
 * will be pressed, the real files behind links and "..". The yes is for exactly that, so the tool
 * gets it back (`approvedUpload`) and refuses when the page, the button or a file is another one
 * by the time it runs. No Electron here: the look at the page is handed in (mcp.ts).
 */

export { UPLOAD_TOOL }

export interface UploadSeen {
  /** What a move to another site is told by. */
  origin: string
  /** The page's host, as the person reads it. */
  site: string
  /** The button, field or area the agent pointed at. */
  aim?: { kind: 'field' | 'button' | 'area' | 'missing'; name: string }
}

export interface UploadApproval {
  seen: UploadSeen | null
  files: string[]
}

type Input = Record<string, unknown>
type Look = (
  workspaceId: string,
  chatId: string | null | undefined,
  input: Input
) => Promise<UploadSeen | null>

/** How long looking at the page may keep the card waiting. */
const LOOK_MS = 3000
/** How long a yes is good for: the call follows it at once. */
const KEEP_MS = 10 * 60_000
/** Characters of file paths on the card. */
const LIST_CHARS = 1500

let look: Look | null = null
export function setUploadLook(fn: Look | null): void {
  look = fn
}

/** On one line, with whatever would move or hide text written out. */
export const plainText = (s: string): string =>
  s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`)

/** A name the page chose: one short line, and no quotes to end its own early. */
export const pageName = (s: string): string => {
  const t = plainText(s.replace(/\s+/g, ' ')).replace(/[“”"]/g, "'").trim()
  return t.length > 60 ? `${t.slice(0, 59)}…` : t
}

/** `frame` as the host name it has to be, or null. */
export function frameHost(frame: unknown): string | null {
  if (typeof frame !== 'string' || !/^[a-z0-9.\-:[\]]{1,260}$/i.test(frame)) return null
  try {
    const host = new URL(`https://${frame}`).host
    return host === frame.toLowerCase() ? host : null
  } catch {
    return null
  }
}

export function siteOf(url: string): { origin: string; site: string } {
  try {
    const u = new URL(url)
    if (u.host) return { origin: u.origin === 'null' ? url : u.origin, site: u.host }
    if (u.protocol === 'file:') return { origin: url, site: 'a page on this Mac' }
  } catch {
    // no address at all
  }
  return { origin: url, site: 'a page with no address' }
}

const pathsOf = (input: Input): string[] =>
  Array.isArray(input.paths) ? input.paths.map(String) : []

/** The file a path really is: links followed, ".." worked out. */
export const realFile = (p: string): string => (p.startsWith('/') ? realish(p) : p)

/** The card's text. Without a look at the page it can only say "the page". */
export function uploadPreview(input: unknown, seen?: UploadSeen | null): string {
  const o = (input ?? {}) as Input
  const files = pathsOf(o).map((p) => plainText(realFile(p)))
  const page = seen ? `the page on ${seen.site}` : 'the page in the browser'
  const to = o.frame
    ? `a frame from ${frameHost(o.frame) ?? '(not a site name)'} in ${page}`
    : (seen?.site ?? page)
  const name = seen?.aim ? `“${seen.aim.name || 'no name'}”` : ''
  const by = !seen?.aim
    ? ''
    : seen.aim.kind === 'field'
      ? ` in the field ${name}`
      : seen.aim.kind === 'missing'
        ? ' by pressing “something that is not on the page”'
        : ` by pressing ${name}`
  const shown: string[] = []
  let size = 0
  for (const f of files) {
    const line = f.length > 500 ? `…${f.slice(-499)}` : f
    if (shown.length && size + line.length > LIST_CHARS) break
    shown.push(line)
    size += line.length + 1
  }
  const more = files.length - shown.length
  return [
    `Upload ${files.length === 1 ? 'a file' : `${files.length} files`} to ${to}${by}`,
    ...shown,
    ...(more > 0 ? [`… and ${more} more, not shown here`] : [])
  ].join('\n')
}

const given = new Map<string, UploadApproval & { at: number }>()

const keyOf = (workspaceId: string, chatId: string | null | undefined, o: Input): string =>
  JSON.stringify([
    chatId ?? workspaceId,
    pathsOf(o),
    ...['index', 'text', 'x', 'y', 'input', 'frame'].map((k) => o[k] ?? null)
  ])

/** The card for one call, from a look at the page now; `allowed` keeps the yes for the tool. */
export async function uploadCard(
  workspaceId: string,
  chatId: string | null | undefined,
  input: unknown
): Promise<{ preview: string; allowed: () => void }> {
  const o = (input ?? {}) as Input
  let timer: ReturnType<typeof setTimeout> | undefined
  const seen = look
    ? await Promise.race([
        look(workspaceId, chatId, o).catch(() => null),
        new Promise<null>((r) => (timer = setTimeout(() => r(null), LOOK_MS)))
      ])
    : null
  clearTimeout(timer)
  const files = pathsOf(o).map(realFile)
  return {
    preview: uploadPreview(o, seen),
    allowed: () => void given.set(keyOf(workspaceId, chatId, o), { seen, files, at: Date.now() })
  }
}

/** A call that goes ahead without a card: an older yes for the same words is not about it. */
export function forgetUpload(
  workspaceId: string,
  chatId: string | null | undefined,
  input: unknown
): void {
  given.delete(keyOf(workspaceId, chatId, (input ?? {}) as Input))
}

/** What the person said yes to for this very call, if they were asked. */
export function approvedUpload(
  workspaceId: string,
  chatId: string | null | undefined,
  input: unknown
): UploadApproval | undefined {
  const key = keyOf(workspaceId, chatId, (input ?? {}) as Input)
  const a = given.get(key)
  if (a && Date.now() - a.at > KEEP_MS) given.delete(key)
  else return a
  return undefined
}
