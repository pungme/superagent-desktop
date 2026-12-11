/**
 * Every picture in a conversation, in the order it appeared: what the user
 * attached, what a tool returned (a screenshot), and what the agent showed in
 * its reply. This is what the chat's Images view lists.
 */
export type ChatImageRef =
  /** Bytes already in the window: a picture the user attached here. */
  | { kind: 'data'; key: string; from: 'you'; src: string; at?: number }
  /** Kept by the Mac under a message or tool id: fetched by id and index. */
  | { kind: 'remote'; key: string; from: 'you' | 'agent'; id: string; index: number; at?: number }
  /** Named in the agent's reply: a path on this Mac, or a web address. */
  | { kind: 'path'; key: string; from: 'agent'; src: string; alt: string; at?: number }

interface MessageLike {
  id: string
  role: 'user' | 'assistant'
  text: string
  images?: string[]
  imageCount?: number
  at?: number
  system?: boolean
}
type ItemLike =
  | { kind: 'msg'; msg: MessageLike }
  | { kind: 'tool'; tool: { id: string; imageCount?: number } }
  | { kind: string }

/** The images a piece of Markdown shows, leaving out anything inside code. */
/**
 * Markdown takes no space in a picture's address, and a path on a Mac often
 * has one ("Application Support"): written plainly, the whole thing shows as
 * text. Such a path is put in angle brackets, which is how markdown wants it.
 * Code is left as written.
 */
export function spacedImagePaths(text: string): string {
  if (!text.includes('![')) return text
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(
            /(!\[[^\]\n]*\]\()\s*((?:\/|~\/|file:\/\/)[^()<>\n"]*[^()<>\n"\s])\s*(\))/g,
            (all, open: string, path: string, close: string) =>
              /\s/.test(path) ? `${open}<${path}>${close}` : all
          )
    )
    .join('')
}

/**
 * A report that names its screenshots as plain paths ("Light: `/Users/…/first-chat-1440-light.png`")
 * showed the text, not the pictures (2026-12-11, "why is it not rendered"). A local png / jpg / webp /
 * gif path that stands alone in an inline code span, or sits bare in prose after a space, a colon or a
 * bracket, becomes the markdown image of that file, so it renders as the same clickable thumbnail.
 * Fenced code, existing markdown images and links are left as written.
 */
const PIC_EXT = '(?:png|jpe?g|webp|gif)'
export function picturePathsToImages(text: string): string {
  if (!/\.(?:png|jpe?g|webp|gif)/i.test(text)) return text
  const name = (p: string): string => decodeURIComponent(p.split('/').pop() ?? p).replace(/[\[\]]/g, '')
  const toImg = (p: string): string => {
    const clean = p.replace(/^file:\/\//, '')
    return `![${name(clean)}](${/\s/.test(clean) ? `<${clean}>` : clean})`
  }
  return text
    .split(/(```[\s\S]*?(?:```|$))/g)
    .map((part, i) => {
      if (i % 2) return part
      return part
        .split(/(!\[[^\]\n]*\]\([^)\n]*\)|\[[^\]\n]*\]\([^)\n]*\))/g)
        .map((seg, j) => {
          if (j % 2) return seg
          // An inline code span that is only a path (spaces allowed inside it).
          let out = seg.replace(
            new RegExp('`((?:file://)?(?:~/|/)[^`\\n]*?\\.' + PIC_EXT + ')`', 'gi'),
            (_a, p: string) => toImg(p)
          )
          // A bare path in prose (no spaces in it).
          out = out.replace(
            new RegExp('(^|[\\s(])((?:file://)?(?:~/|/)[^\\s"\'()<>`\\]]*[^\\s"\'()<>`\\].,;:!?]\\.' + PIC_EXT + ')(?=$|[\\s)\\].,;:!?])', 'gi'),
            (_a, pre: string, p: string) => `${pre}${toImg(p)}`
          )
          return out
        })
        .join('')
    })
    .join('')
}

export function markdownImages(text: string): { src: string; alt: string }[] {
  const prose = spacedImagePaths(text).replace(/```[\s\S]*?(```|$)/g, '').replace(/`[^`\n]*`/g, '')
  const found: { src: string; alt: string }[] = []
  const re = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g
  for (let m = re.exec(prose); m; m = re.exec(prose))
    found.push({ alt: m[1], src: m[2].replace(/^<|>$/g, '') })
  return found
}

export function chatImageRefs(items: ItemLike[]): ChatImageRef[] {
  const out: ChatImageRef[] = []
  for (const it of items) {
    if (it.kind === 'tool' && 'tool' in it) {
      for (let i = 0; i < (it.tool.imageCount ?? 0); i++)
        out.push({
          kind: 'remote',
          key: `${it.tool.id}:${i}`,
          from: 'agent',
          id: it.tool.id,
          index: i
        })
      continue
    }
    if (it.kind !== 'msg' || !('msg' in it)) continue
    const m = it.msg
    if (m.system) continue
    if (m.images?.length)
      m.images.forEach((src, i) =>
        out.push({ kind: 'data', key: `${m.id}:${i}`, from: 'you', src, at: m.at })
      )
    else
      for (let i = 0; i < (m.imageCount ?? 0); i++)
        out.push({
          kind: 'remote',
          key: `${m.id}:${i}`,
          from: m.role === 'user' ? 'you' : 'agent',
          id: m.id,
          index: i,
          at: m.at
        })
    if (m.role === 'assistant')
      markdownImages(m.text).forEach((im, i) =>
        out.push({ kind: 'path', key: `${m.id}:md:${i}`, from: 'agent', ...im, at: m.at })
      )
  }
  return out
}

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/heic': 'heic'
}

/** A data: URL as its type and bytes (base64), or null when it is not one. */
export function dataUrlParts(
  url: string
): { mediaType: string; ext: string; base64: string } | null {
  const m = /^data:([\w/+.-]+);base64,(.+)$/s.exec(url)
  if (!m || !EXT[m[1]]) return null
  return { mediaType: m[1], ext: EXT[m[1]], base64: m[2] }
}

/**
 * A file name that is free in a folder: "shot.png", then "shot 2.png". Names
 * are compared without regard to case, as the Mac's disk does.
 */
export function freeName(taken: string[], wanted: string): string {
  const clean = wanted.replace(/[/\\:\0]/g, '-').trim() || 'image'
  const has = new Set(taken.map((n) => n.toLowerCase()))
  if (!has.has(clean.toLowerCase())) return clean
  const dot = clean.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, '']
  for (let n = 2; ; n++) {
    const next = `${stem} ${n}${ext}`
    if (!has.has(next.toLowerCase())) return next
  }
}

/** The name a picture with no file behind it is saved under. */
export function stampedName(ext: string, now = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `Superagent ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} at ${p(now.getHours())}.${p(now.getMinutes())}.${p(now.getSeconds())}.${ext}`
}

/** The day a picture arrived, as a heading: Today, Yesterday, a weekday this week, else the date. */
export function dayLabel(at: number | undefined, now = Date.now()): string {
  if (!at) return 'Earlier'
  const day = (t: number): number => {
    const d = new Date(t)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  const d = new Date(at)
  if (days < 7) return d.toLocaleDateString('en-GB', { weekday: 'long' })
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' })
  })
}

/** Pictures newest first, in runs of the same day. */
export function imagesByDay(
  images: ChatImageRef[],
  now = Date.now()
): { day: string; images: ChatImageRef[] }[] {
  const groups: { day: string; images: ChatImageRef[] }[] = []
  for (const im of [...images].reverse()) {
    const day = dayLabel(im.at, now)
    const last = groups[groups.length - 1]
    if (last && last.day === day) last.images.push(im)
    else groups.push({ day, images: [im] })
  }
  return groups
}

/** A file's name from a path or address: the last part, decoded, without a query. */
export function baseName(src: string): string {
  if (/^data:/i.test(src)) return ''
  const clean = src.replace(/[?#].*$/, '').replace(/\/+$/, '')
  const last = clean.slice(clean.lastIndexOf('/') + 1)
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

/** What a picture is called in the viewer: its file name, else what it is. */
export function imageName(image: ChatImageRef): string {
  if (image.kind === 'path') return baseName(image.src) || image.alt || 'Picture'
  if (image.kind === 'remote' && image.from === 'agent') return 'Screenshot'
  return 'Attachment'
}

/** Files and addresses (an agent's pictures, a reply's) as a gallery, in order, without repeats. */
export function pathGallery(srcs: string[], prefix = 'p'): ChatImageRef[] {
  const seen = new Set<string>()
  const out: ChatImageRef[] = []
  for (const src of srcs) {
    if (!src || seen.has(src)) continue
    seen.add(src)
    out.push({ kind: 'path', key: `${prefix}:${out.length}:${src}`, from: 'agent', src, alt: '' })
  }
  return out
}

/** The pictures to keep decoded around position `at`: it and its neighbours, nothing more. */
export function neighbours(at: number, length: number): number[] {
  if (at < 0 || at >= length) return []
  return [at, at - 1, at + 1].filter((i) => i >= 0 && i < length)
}
