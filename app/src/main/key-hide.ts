import { HIDDEN, secretForms } from '../shared/logins'

/**
 * Taking a key out of text an agent reads. A net, not a wall: it finds the key and the ways a
 * program ordinarily writes one (encoded, escaped, base64, hex, backwards), not every way a program
 * set on it could. That is why a command gets a key only after the person said yes to it.
 */

const SECRET_WORD =
  /(token|secret|passw|passphrase|private|credential|auth|api[-_]?key|access[-_]?key|key[-_]?data|key)/i

function decoded(s: string): string | null {
  if (s.length < 24 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) return null
  try {
    const t = Buffer.from(s, 'base64').toString('utf8')
    return /^-----BEGIN /.test(t) ? t : null
  } catch {
    return null
  }
}

/**
 * The parts of a key worth hiding. For one line, that line. For a file: the whole text, the value
 * after every name that sounds secret (token:, client-key-data:, "private_key":), the lines of a
 * PEM block, and any long random-looking word. Names, addresses and settings stay readable: hiding
 * the cluster's address in every answer would make the answers useless.
 */
export function secretParts(value: string): string[] {
  const v = value.trim()
  if (!v) return []
  const out = new Set<string>([v])
  const pem = (text: string): void => {
    let inside = false
    for (const l of text.split(/\r?\n/)) {
      const line = l.trim()
      if (line.includes('-----BEGIN')) inside = true
      else if (line.includes('-----END')) inside = false
      else if (inside && line.length >= 16) out.add(line)
    }
  }
  if (v.includes('\n') || v.startsWith('{')) {
    pem(v)
    pem(v.replace(/\\n/g, '\n'))
    for (const m of v.matchAll(
      /["']?([\w.-]+)["']?\s*[:=]\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|([^\s,}\]]+))/g
    )) {
      const val = m[2] ?? m[3] ?? m[4] ?? ''
      if (val.length >= 6 && SECRET_WORD.test(m[1]) && !/^(true|false|null|none)$/i.test(val)) {
        out.add(val)
        if (val.includes('\\n')) out.add(val.replace(/\\n/g, '\n').trim())
      }
    }
    for (const w of v.split(/[\s"',{}[\]]+/)) {
      if (w.length < 20 || /^[a-z]+:\/\//i.test(w) || w.startsWith('/')) continue
      if (
        /\d/.test(w) &&
        /[A-Za-z]/.test(w) &&
        /^[\w+/=.~-]+$/.test(w) &&
        !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(w)
      )
        out.add(w)
    }
  }
  for (const p of [...out]) {
    const d = decoded(p)
    if (d) {
      out.add(d.trim())
      pem(d)
    }
  }
  return [...out].filter((p) => p.length >= 4)
}

function hexOf(s: string): string {
  return Buffer.from(s, 'utf8').toString('hex')
}

/** base64 of a text that contains the key somewhere inside: the three ways it can be aligned. */
function innerBase64(s: string): string[] {
  if (s.length < 12) return []
  const out: string[] = []
  for (let pad = 0; pad < 3; pad++) {
    const b = Buffer.from('\0'.repeat(pad) + s, 'utf8')
      .toString('base64')
      .replace(/=+$/, '')
    // The first and last characters depend on what stands beside it.
    out.push(b.slice(pad ? 4 : 0, -2))
  }
  return out.filter((x) => x.length >= 12)
}

/**
 * As Python prints it, the way `aws --debug` and a traceback do (review 8): `\'` and `\\`, for text and for
 * bytes, and the same around the JSON of a request. The quote is only escaped when both kinds are in the text.
 */
function pythonForms(s: string): string[] {
  const json = JSON.stringify(s).slice(1, -1)
  const ascii = json.replace(
    /[\u007f-\uffff]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  )
  const x = (n: number): string => '\\x' + n.toString(16).padStart(2, '0')
  const named: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' }
  const out = [ascii]
  for (const t of [s, json, ascii]) {
    const text = t
      .replace(/\\/g, '\\\\')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, (c) => named[c] ?? x(c.charCodeAt(0)))
    const bytes = text.replace(/[^\u0000-\u007f]+/g, (c) =>
      [...Buffer.from(c, 'utf8')].map(x).join('')
    )
    for (const f of [text, bytes]) out.push(f, f.replace(/'/g, "\\'"))
  }
  return out
}

/** Every spelling of these parts that is looked for, longest first. */
export function hiddenForms(parts: string[]): string[] {
  const all = new Set<string>()
  for (const p of parts) {
    const plain = secretForms(p)
    for (const f of plain) all.add(f)
    if (plain.length) for (const f of pythonForms(p)) all.add(f)
    for (const f of innerBase64(p)) all.add(f)
    if (p.length >= 8) {
      all.add(hexOf(p))
      all.add(hexOf(p).toUpperCase())
      all.add([...p].reverse().join(''))
    }
  }
  return [...all].sort((a, b) => b.length - a.length)
}

export function hideForms(text: string, forms: string[]): string {
  let out = text
  for (const f of forms) if (out.includes(f)) out = out.split(f).join(HIDDEN)
  return out
}

/** What a command printed, as an agent may read it: colour codes out first (they can split a key). */
export function cleanOutput(text: string, forms: string[]): string {
  const plain = text
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, '')
  return hideForms(plain, forms)
}
