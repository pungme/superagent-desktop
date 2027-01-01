/**
 * The files in one mail, taken out of its raw text (Apple Mail's `source`), so that Mail itself writes
 * nothing: it is shut in by macOS and could only save to a few folders anyway. A stranger wrote every
 * byte here: sizes, depth and the number of parts are limited, and a file's own name is only ever a hint.
 */
export interface MailPart {
  type: string
  /** What the sender calls it. Never used as a name on this Mac. */
  name: string
  data: Buffer
  /** Drawn inside the words of the mail (a logo), not attached to it. */
  inline?: true
}
export interface OpenedMail {
  files: MailPart[]
  /** Its words, plain. */
  text: string
  /** Something was cut off or could not be unpacked. */
  partly: boolean
  /** How many attached files are named in it without a byte of them: not loaded by Mail yet. */
  missing: number
  /** Mails inside this one: Mail counts each as a file. */
  inside: number
}
/** A name that says it is a paper, or a photo of one. */
export const PAPER = /\.(pdf|xml|csv|hei[cf]|tiff?)$/i
const MAX_PARTS = 60
const MAX_DEPTH = 8
export const MAX_FILE = 20 * 1024 * 1024

function headers(block: string): Map<string, string> {
  const h = new Map<string, string>()
  for (const line of block.slice(0, 100_000).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const at = line.indexOf(':')
    const k = line.slice(0, at).trim().toLowerCase()
    if (at > 0 && !h.has(k)) h.set(k, line.slice(at + 1).trim())
  }
  return h
}
/** `boundary="x"`, `filename*=UTF-8''r%C3%A9.pdf`, `filename*0="a"`. */
function param(value: string, name: string): string {
  const parts: string[] = []
  const re = new RegExp(`(?:^|;)\\s*${name}(?:\\*(\\d+))?(\\*)?\\s*=\\s*("(?:[^"\\\\]|\\\\.)*"|[^;]*)`, 'gi')
  for (const m of value.matchAll(re)) {
    let v = m[3].trim().replace(/^"|"$/g, '').replace(/\\(.)/g, '$1')
    if (m[2]) {
      try {
        v = decodeURIComponent(v.replace(/^[^']*'[^']*'/, ''))
      } catch {
        // Left as it is: only a hint.
      }
    }
    parts[Number(m[1] ?? 0) % 50] = v
  }
  return parts.join('')
}
const quotedPrintable = (s: string): Buffer =>
  Buffer.from(s.replace(/=[ \t]*\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, x: string) => String.fromCharCode(parseInt(x, 16))), 'latin1')

function decode(body: string, how: string): Buffer {
  if (/base64/i.test(how)) return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64')
  if (/quoted-printable/i.test(how)) return quotedPrintable(body)
  return Buffer.from(body, 'utf8')
}
const words = (html: string): string =>
  html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\b[^>]*>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&euro;/gi, '€').replace(/&pound;/gi, '£')

export function openMail(source: string): OpenedMail {
  const out: OpenedMail = { files: [], text: '', partly: false, missing: 0, inside: 0 }
  let html = ''
  let seen = 0
  const walk = (raw: string, depth: number): void => {
    if (++seen > MAX_PARTS || depth > MAX_DEPTH) return void (out.partly = true)
    const cut = /\r?\n\r?\n/.exec(raw)
    // Without an empty line there is no body: a file that is only named here, or nothing.
    const h = headers(cut ? raw.slice(0, cut.index) : raw)
    const body = cut ? raw.slice(cut.index + cut[0].length) : ''
    const ct = h.get('content-type') ?? 'text/plain'
    const type = ct.split(';')[0].trim().toLowerCase()
    if (type.startsWith('multipart/')) {
      const b = param(ct, 'boundary')
      if (!b || b.length > 200) return void (out.partly = true)
      const pieces = `\n${body}`.split(new RegExp(`\\r?\\n--${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=--|[ \\t]*\\r?\\n)`))
      for (const p of pieces.slice(1)) {
        if (p.startsWith('--')) break
        walk(p.replace(/^[ \t]*\r?\n/, ''), depth + 1)
      }
      return
    }
    const where = h.get('content-disposition') ?? ''
    const name = param(where, 'filename') || param(ct, 'name')
    if (/^text\/(plain|html)$/.test(type) && !name && !/^attachment/i.test(where)) {
      if (body.length > 2_000_000) return void (out.partly = true)
      const t = decode(body, h.get('content-transfer-encoding') ?? '')
      const s = t.toString(/iso-8859|windows-125/i.test(param(ct, 'charset')) ? 'latin1' : 'utf8')
      if (type === 'text/plain') out.text += s + '\n'
      else html += words(s) + '\n'
      return
    }
    // A mail inside the mail is somebody else's, forwarded: its files count too.
    if (type === 'message/rfc822') return (out.inside++, walk(body, depth + 1))
    if (body.length > MAX_FILE * 1.4) return void (out.partly = true)
    const data = decode(body, h.get('content-transfer-encoding') ?? '')
    const inline = !/^attachment/i.test(where) && h.has('content-id')
    if (data.length) out.files.push({ type, name: name.slice(0, 200), data, ...(inline ? { inline: true as const } : {}) })
    // Attached, and nothing of it is here. A drawing in the words may be a logo; anything else is no drawing.
    else if (!inline || !/^image\//.test(type) || PAPER.test(name)) out.missing++
  }
  walk(source, 0)
  out.text = (out.text.trim() || html).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, 60_000)
  return out
}
