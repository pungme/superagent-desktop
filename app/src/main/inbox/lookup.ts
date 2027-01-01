import { execFile } from 'node:child_process'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, extname, join, relative, sep } from 'node:path'
import type { Passage } from '../../shared/inbox-read'
import { privateFindings } from '../../shared/user-app-package'

/**
 * Finds passages for one question in the folders the person picked: plain code, no agent, so nothing
 * written in a mail or a file can make it look elsewhere. Only text the project itself keeps: no
 * ignored file, no link, nothing whose name or content looks like a key.
 */
const TEXT = new Set(['.md', '.mdx', '.txt', '.rst', '.html', '.htm', '.csv', '.json', '.yml', '.yaml', '.toml', '.xml', '.ts', '.tsx', '.js', '.jsx', '.py', '.rb', '.go', '.rs', '.swift', '.kt', '.java', '.php', '.vue', '.svelte', '.sql', '.strings', '.tex', '.org', '.adoc'])
const SKIP_DIR = /^(\..*|node_modules|dist|out|build|vendor|Pods|DerivedData|target|venv|__pycache__|coverage)$/
export const SECRET_NAME = /(^|[\\/])\.|secret|credential|passw|passwort|kennwort|token|\.(pem|key|p12|pfx|keystore|kdbx|ovpn)$|id_(rsa|ed25519|ecdsa)|service.?account|private/i
const FILE_MAX = 400_000
const FILES_MAX = 6000

function tracked(root: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 32 * 1024 * 1024, timeout: 10_000 }, (e, out) => resolve(e ? null : out.split('\0').filter(Boolean)))
  })
}
async function walked(root: string): Promise<string[]> {
  const out: string[] = []
  const go = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8 || out.length >= FILES_MAX * 3) return
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => []))
      if (e.isDirectory()) {
        if (!SKIP_DIR.test(e.name)) await go(join(dir, e.name), depth + 1)
      } else if (e.isFile()) out.push(relative(root, join(dir, e.name)))
  }
  await go(root, 0)
  return out
}

/** Words that stand in the question itself, beside the ones the reader named. */
const LITTLE = new Set('the and for with that this what when where which does have are you your our can will how much many der die das und ist sind wie was wann wir ihr ihre ein eine les des une est que qui para por los las'.split(' '))
export const wordsFor = (question: string, more: string[]): string[] =>
  [...new Set([...more.map((w) => w.toLowerCase()), ...(question.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]{2,}/gu) ?? [])])].filter((w) => !LITTLE.has(w)).slice(0, 16)

async function readText(root: string, file: string): Promise<string | null> {
  const path = join(root, file)
  try {
    const real = await realpath(path)
    // A link anywhere on the way out of the project is not the project's.
    if (real !== root && !real.startsWith(root + sep)) return null
    const st = await lstat(path)
    if (!st.isFile() || st.size > FILE_MAX) return null
    const h = await open(real, 'r')
    try {
      const text = (await h.readFile()).toString('utf8')
      return text.includes('\0') ? null : text
    } finally {
      await h.close()
    }
  } catch {
    return null
  }
}

/** Pieces of a few lines, cut at empty lines, at most 700 characters. */
export function pieces(text: string): string[] {
  const out: string[] = []
  let now = ''
  for (const block of text.split(/\n\s*\n/)) {
    const b = block.trim().slice(0, 5000)
    // A heading goes with what stands under it.
    if (now && now.length + b.length > 700) {
      out.push(now)
      now = ''
    }
    if (b.length > 700) for (let i = 0; i < b.length; i += 600) out.push(b.slice(i, i + 700))
    else now = now ? `${now}\n${b}` : b
  }
  if (now) out.push(now)
  return out
}

export async function passagesFor(question: string, more: string[], projects: { name: string; path: string }[], signal?: AbortSignal): Promise<Passage[]> {
  const words = wordsFor(question, more)
  if (!words.length) return []
  const best: (Passage & { score: number })[] = []
  for (const p of projects.slice(0, 5)) {
    const root = await realpath(p.path).catch(() => null)
    if (!root) continue
    const files = ((await tracked(root)) ?? (await walked(root)))
      .filter((f) => TEXT.has(extname(f).toLowerCase()) && !SECRET_NAME.test(f) && !f.split(/[\\/]/).slice(0, -1).some((d) => SKIP_DIR.test(d)))
      // What is written for people comes first.
      .sort((a, b) => Number(/\.(md|mdx|txt|html?|csv)$/i.test(b)) - Number(/\.(md|mdx|txt|html?|csv)$/i.test(a)))
      .slice(0, FILES_MAX)
    for (let i = 0; i < files.length; i += 16) {
      if (signal?.aborted) return []
      const texts = await Promise.all(files.slice(i, i + 16).map((f) => readText(root, f)))
      texts.forEach((text, n) => {
        if (!text) return
        const file = files[i + n]
        const low = text.toLowerCase()
        if (!words.some((w) => low.includes(w))) return
        const inName = words.filter((w) => basename(file).toLowerCase().includes(w)).length
        for (const piece of pieces(text)) {
          const l = piece.toLowerCase()
          const score = words.reduce((s, w, at) => s + (l.includes(w) ? (at < more.length ? 2 : 1) : 0), 0) + inName
          if (score >= 2) best.push({ project: p.name, file, text: piece, score: score + (/\.(md|mdx|txt|html?)$/i.test(file) ? 1 : 0) })
        }
        if (best.length > 400) best.sort((a, b) => b.score - a.score).splice(100)
      })
    }
  }
  return best
    .sort((a, b) => b.score - a.score)
    .filter((p) => !/(password|passwort|secret|api.?key|token)\s*[:=]/i.test(p.text) && !privateFindings({ 'x.txt': Buffer.from(p.text) }).some((f) => /password|key/i.test(f.what)))
    .slice(0, 8)
    .map(({ score: _s, ...p }) => p)
}
