import type { ServerFrame, WireChat } from '../../shared/companion-protocol'
import { stringifyForPhone } from './wire-json'

/**
 * No message to a phone is bigger than the way there takes.
 *
 * Over 1,048,576 characters the self-hosted relay hangs up on the Mac, and the iPhone's own socket
 * (URLSessionWebSocketTask, which the app leaves at its default) hangs up on any relay that let it
 * through. Either way the phone reconnects, asks the same again and is cut off again: "iPhone
 * offline" on a Mac that is fine. So a frame over the limit is shortened, split or refused before
 * it is sealed, and the caller logs it.
 */
export const RELAY_FRAME_MAX = 1_000_000
/** The same Wi-Fi: DirectTransport.swift takes 8 MB. */
export const DIRECT_FRAME_MAX = 8_000_000

/** Characters on the wire once sealed: base64 of nonce (12), text and tag (16). */
export function sealedLength(plain: string): number {
  return 4 * Math.ceil((Buffer.byteLength(plain) + 28) / 3)
}

export interface Fitted {
  /** What to seal and send, in order; none when nothing of it can go. */
  wires: string[]
  /** For the log: what was done to it. Kinds and sizes only, never what it says. */
  note?: string
}

export function fitFrame(frame: ServerFrame, max: number): Fitted {
  const whole = stringifyForPhone(frame)
  const size = sealedLength(whole)
  if (size <= max) return { wires: [whole] }
  const fits = (f: ServerFrame): string | null => {
    const wire = stringifyForPhone(f)
    return sealedLength(wire) <= max ? wire : null
  }
  const was = `'${frame.t}' of ${size} bytes is more than the link takes`
  switch (frame.t) {
    // The phone waits for an answer: it gets one, in words.
    case 'res':
      return {
        wires: [
          stringifyForPhone({
            t: 'res',
            id: frame.id,
            ok: false,
            error: {
              code: 'unavailable',
              message: `This is too big to send to the phone (${(size / 1e6).toFixed(1)} MB). Open it on the Mac.`
            }
          })
        ],
        note: `${was}: refused`
      }
    case 'event': {
      for (let keep = 60_000; keep >= 200; keep = Math.floor(keep / 2)) {
        const wire = fits({
          ...frame,
          event: { ...frame.event, data: cutStrings(frame.event.data, keep) }
        })
        if (wire) return { wires: [wire], note: `${was}: its texts cut to ${keep}` }
      }
      // Very many short lines: the first of them, and a line saying so.
      const d = frame.event.data
      if (d.kind === 'diff')
        for (const lines of [5000, 1000, 200, 20]) {
          const hunks = d.hunks.slice(0, lines).map((h) => ({
            ...h,
            removed: cutLines(h.removed, lines),
            added: cutLines(h.added, lines)
          }))
          const data = cutStrings({ ...d, hunks }, 500)
          const wire = fits({ ...frame, event: { ...frame.event, data } })
          if (wire) return { wires: [wire], note: `${was}: its first ${lines} lines` }
        }
      // Its number must arrive: the phone reads a missing one as a gap and asks for it again.
      const hidden = { ...frame, event: { ...frame.event, data: { kind: 'hidden' } as never } }
      return { wires: [stringifyForPhone(hidden)], note: `${was}: hidden` }
    }
    case 'delta': {
      const half = splitAt(frame.text)
      if (half === null) break
      const a = fitFrame({ ...frame, text: frame.text.slice(0, half) }, max)
      const b = fitFrame({ ...frame, text: frame.text.slice(half) }, max)
      return { wires: [...a.wires, ...b.wires], note: `${was}: split` }
    }
    case 'welcome':
    case 'chats':
    case 'chatsDelta': {
      const fit = fitChats(frame, max)
      const wire = fits(fit.frame)
      if (wire) return { wires: [wire], note: fit.note }
      break
    }
  }
  return { wires: [], note: `${was}: not sent` }
}

type ChatsFrame = Extract<ServerFrame, { t: 'welcome' | 'chats' | 'chatsDelta' }>

/**
 * The chat list as it can go: the last words of each chat left out first, then the chats nobody
 * touched for longest. The session does this before it notes what the phone holds (chats-delta.ts),
 * so a chat left out goes with the next list it is in.
 */
export function fitChats<F extends ChatsFrame>(frame: F, max: number): { frame: F; note?: string } {
  const size = sealedLength(JSON.stringify(frame))
  const fits = (f: F): boolean => sealedLength(stringifyForPhone(f)) <= max
  if (size <= max || fits(frame)) return { frame }
  const was = `'${frame.t}' of ${size} bytes is more than the link takes`
  const bare = frame.chats.map((c) => ({ ...c, preview: undefined }))
  // Not only the chats may be too much, but the projects: without a welcome the phone never gets in
  // at all. So the projects whole, then with shorter texts, then none; each once.
  const trees: { of: object; note: string }[] = [{ of: {}, note: '' }]
  if (frame.t === 'welcome' && frame.tree.length)
    trees.push(
      { of: { tree: cutStrings(frame.tree, 2000) }, note: ', the projects cut' },
      { of: { tree: cutStrings(frame.tree, 200) }, note: ', the projects cut' },
      { of: { tree: [] }, note: ', without the projects' }
    )
  for (const { of, note } of trees) {
    const base: F = { ...frame, ...of }
    // Too much even without a single chat: no use trying fewer and fewer of them.
    if (!fits({ ...base, chats: [] })) continue
    const all: F = { ...base, chats: bare }
    if (fits(all)) return { frame: all, note: `${was}: without previews${note}` }
    for (let n = Math.floor(bare.length * 0.8); n >= 1; n = Math.floor(n * 0.8)) {
      const some: F = { ...base, chats: latest(bare, n) }
      if (fits(some))
        return { frame: some, note: `${was}: only ${n} of ${bare.length} chats${note}` }
    }
  }
  return { frame }
}

/** The `n` used last, pinned ones first, in the order they came. */
function latest(chats: WireChat[], n: number): WireChat[] {
  const keep = new Set(
    [...chats]
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt)
      .slice(0, n)
      .map((c) => c.id)
  )
  return chats.filter((c) => keep.has(c.id))
}

/** The middle of a text, never inside a character of two halves; null when there is nothing to split. */
function splitAt(text: string): number | null {
  const at = text.length >> 1
  if (at < 1) return null
  const code = text.charCodeAt(at)
  return code >= 0xdc00 && code <= 0xdfff ? (at > 1 ? at - 1 : null) : at
}

const cutLines = (lines: string[], keep: number): string[] =>
  lines.length > keep
    ? [
        ...lines.slice(0, keep),
        `… [${(lines.length - keep).toLocaleString('en-US')} more lines, not sent to the phone]`
      ]
    : lines

/** The same value with every longer string cut, and saying so. */
function cutStrings<T>(value: T, keep: number): T {
  if (typeof value === 'string')
    return (
      value.length > keep
        ? `${value.slice(0, keep)}\n\n… [${(value.length - keep).toLocaleString('en-US')} more characters, not sent to the phone]`
        : value
    ) as T
  if (Array.isArray(value)) return value.map((v) => cutStrings(v, keep)) as T
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cutStrings(v, keep)])) as T
  return value
}
