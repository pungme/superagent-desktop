/**
 * A shell command cut into words, operators and redirects, for shell-writes.ts. It keeps what a word
 * is made of (plain text, a variable, a command whose output it is), so what is not known before the
 * command runs is never mistaken for text. Syntax it does not follow throws `Unclear`: functions,
 * `case`, arrays, arithmetic that assigns, zsh's glob qualifiers. Pure.
 */

/** Cannot follow this command: the whole of it is unclear. */
export class Unclear extends Error {}

export type Piece =
  | { lit: string; quoted: boolean }
  | { name: string; quoted: boolean }
  /** $( … ), ` … ` or <( … ): the command inside. */
  | { sub: ShellTok[]; raw: string }
  | { unknown: true }
export interface ShellWord {
  pieces: Piece[]
  raw: string
  /** An unquoted * ? [ or {: it stands for names we were not given. */
  glob: boolean
}
export interface Heredoc {
  body: string
  /** Its end word was quoted: the text is used as it is. */
  literal: boolean
}
export type ShellTok =
  { word: ShellWord } | { op: string } | { redirect: string; to: ShellWord } | { heredoc: Heredoc }

export const OPENERS = new Set(['if', 'while', 'until', '{'])
export const CLOSERS = new Set(['fi', 'done', '}'])
const JOINERS = new Set(['then', 'else', 'elif', 'do', '!', 'time'])
export const isKeyword = (w: string): boolean => OPENERS.has(w) || CLOSERS.has(w) || JOINERS.has(w)

const MAX_DEPTH = 8
const REDIRECT = /^\d*(&>>|&>|<<<|<<-|<<|<>|<&|<|>>|>\||>!|>&|>)/

export const lexShell = (command: string): ShellTok[] => new Lexer(command, 0).all(null)

class Lexer {
  private i = 0
  private toks: ShellTok[] = []
  /** A command may start here. */
  private start = true
  /** Inside [[ … ]], where < > ( ) | are plain. */
  private inTest = false
  private pending: string | null = null
  private heredocs: { tag: string; tabs: boolean; put: Heredoc }[] = []

  constructor(
    private readonly s: string,
    private readonly depth: number
  ) {
    if (depth > MAX_DEPTH) throw new Unclear()
  }

  /** To the end of the text, or to the `)` that closes what the caller opened. */
  all(end: ')' | null, from = 0): ShellTok[] {
    const { s } = this
    this.i = from
    let parens = 0
    while (this.i < s.length) {
      const c = s[this.i]
      if (c === '\n') {
        this.i++
        if (this.inTest) continue
        this.op('\n')
        this.readHeredocs()
      } else if (/\s/.test(c)) this.i++
      else if (c === '\\' && s[this.i + 1] === '\n') this.i += 2
      else if (c === '#') {
        while (this.i < s.length && s[this.i] !== '\n') this.i++
      } else if (this.inTest) this.push(this.word())
      else if (c === ')') {
        if (this.pending) throw new Unclear()
        if (parens === 0) {
          if (end !== ')' || this.heredocs.length) throw new Unclear()
          return this.toks
        }
        parens--
        this.i++
        this.toks.push({ op: ')' })
        this.start = false
      } else if (c === '(') {
        // Only where a command may start, and not (( arithmetic )).
        if (!this.start || s[this.i + 1] === '(') throw new Unclear()
        parens++
        this.i++
        this.op('(')
      } else if (!this.redirect()) {
        if (/[;&|]/.test(c)) this.operator()
        else this.push(this.word())
      }
    }
    if (end || parens || this.pending || this.inTest || this.heredocs.length) throw new Unclear()
    return this.toks
  }

  private op(o: string): void {
    if (this.pending) throw new Unclear()
    this.toks.push({ op: o })
    this.start = true
  }

  private operator(): void {
    const two = this.s.slice(this.i, this.i + 2)
    if (two === ';;' || two === ';&') throw new Unclear()
    const long = two === '&&' || two === '||' || two === '|&'
    this.i += long ? 2 : 1
    this.op(two === '|&' ? '|' : long ? two : two[0])
  }

  private redirect(): boolean {
    const m = REDIRECT.exec(this.s.slice(this.i, this.i + 12))
    if (!m) return false
    this.i += m[0].length
    if ((m[1] === '<' || m[1] === '>') && this.s[this.i] === '(') {
      // <(cmd) and >(cmd): the command runs; what stands here is the name of a pipe.
      this.push({ pieces: [this.nested()], raw: '$()', glob: false })
      return true
    }
    if (this.pending) throw new Unclear()
    this.pending = m[1]
    return true
  }

  private push(w: ShellWord): void {
    const op = this.pending
    if (op) {
      this.pending = null
      if (op !== '<<' && op !== '<<-') {
        this.toks.push({ redirect: op, to: w })
        return
      }
      let tag = ''
      let literal = false
      for (const p of w.pieces) {
        if (!('lit' in p)) throw new Unclear()
        tag += p.lit
        literal ||= p.quoted
      }
      const put = { body: '', literal }
      this.toks.push({ heredoc: put })
      this.heredocs.push({ tag, tabs: op === '<<-', put })
      return
    }
    this.toks.push({ word: w })
    if (this.start && w.raw === '[[') this.inTest = true
    else if (this.inTest && w.raw === ']]') this.inTest = false
    if (this.start && /^(?:case|select|function|coproc|repeat|foreach)$/.test(w.raw))
      throw new Unclear()
    this.start = this.start && (isKeyword(w.raw) || /^\w+=/.test(w.raw))
  }

  private readHeredocs(): void {
    const { s } = this
    for (const h of this.heredocs.splice(0)) {
      const lines: string[] = []
      for (;;) {
        if (this.i >= s.length) throw new Unclear()
        const nl = s.indexOf('\n', this.i)
        const to = nl < 0 ? s.length : nl
        let line = s.slice(this.i, to)
        this.i = to + 1
        if (h.tabs) line = line.replace(/^\t+/, '')
        if (line === h.tag) break
        lines.push(line)
      }
      h.put.body = lines.join('\n')
      // Commands in it run while the text is read.
      if (!h.put.literal && /\$\(|`/.test(h.put.body)) throw new Unclear()
    }
  }

  /** At the `(` of a command inside this one. */
  private nested(): Piece {
    const inner = new Lexer(this.s, this.depth + 1)
    const from = this.i + 1
    const sub = inner.all(')', from)
    this.i = inner.i + 1
    return { sub, raw: this.s.slice(from, inner.i) }
  }

  private word(): ShellWord {
    const { s } = this
    const at = this.i
    const pieces: Piece[] = []
    let glob = false
    const lit = (text: string, quoted: boolean): void => {
      const last = pieces[pieces.length - 1]
      if (last && 'lit' in last && last.quoted === quoted) last.lit += text
      else pieces.push({ lit: text, quoted })
    }
    while (this.i < s.length) {
      const c = s[this.i]
      if (/\s/.test(c)) break
      if (c === '\\') {
        if (this.i + 1 >= s.length) throw new Unclear()
        if (s[this.i + 1] !== '\n') lit(s[this.i + 1], true)
        this.i += 2
      } else if (c === "'") {
        const close = s.indexOf("'", this.i + 1)
        if (close < 0) throw new Unclear()
        lit(s.slice(this.i + 1, close), true)
        this.i = close + 1
      } else if (c === '"') {
        this.i++
        lit('', true)
        while (s[this.i] !== '"') {
          if (this.i >= s.length) throw new Unclear()
          if (s[this.i] === '\\') {
            const n = s[this.i + 1] ?? ''
            if (n !== '\n') lit('$`"\\'.includes(n) ? n : '\\' + n, true)
            this.i += 2
          } else if (s[this.i] === '$') pieces.push(this.dollar(true))
          else if (s[this.i] === '`') pieces.push(this.backtick())
          else lit(s[this.i++], true)
        }
        this.i++
      } else if (c === '$') pieces.push(this.dollar(false))
      else if (c === '`') pieces.push(this.backtick())
      else if (!this.inTest && c === '(')
        throw new Unclear() // a function, an array, a glob qualifier
      else if (!this.inTest && /[;&|<>)]/.test(c)) break
      else {
        if (/[*?[]/.test(c) || (c === '{' && s[this.i + 1] !== '}')) glob = true
        lit(c, false)
        this.i++
      }
    }
    const raw = s.slice(at, this.i)
    return { pieces, raw, glob: glob && !/^(?:\[\[?|\{)$/.test(raw) }
  }

  private backtick(): Piece {
    const { s } = this
    let j = this.i + 1
    while (j < s.length && s[j] !== '`') j += s[j] === '\\' ? 2 : 1
    if (j >= s.length) throw new Unclear()
    const raw = s.slice(this.i + 1, j).replace(/\\([`$\\])/g, '$1')
    this.i = j + 1
    return { sub: new Lexer(raw, this.depth + 1).all(null), raw }
  }

  private dollar(quoted: boolean): Piece {
    const { s } = this
    const next = s[this.i + 1]
    if (s.startsWith('$((', this.i)) {
      const close = s.indexOf('))', this.i)
      if (close < 0 || /[`=()'"]/.test(s.slice(this.i + 3, close))) throw new Unclear()
      this.i = close + 2
      return { unknown: true }
    }
    if (next === '(') {
      this.i++
      return this.nested()
    }
    if (next === '{') {
      const close = s.indexOf('}', this.i)
      const inside = close < 0 ? '`' : s.slice(this.i + 2, close)
      this.i = close + 1
      if (/^[A-Za-z_]\w*$/.test(inside)) return { name: inside, quoted }
      if (/[`$=()'"\\{]/.test(inside)) throw new Unclear()
      return { unknown: true }
    }
    if (!quoted && next === "'") {
      this.i += 2
      while (this.i < s.length && s[this.i] !== "'") this.i += s[this.i] === '\\' ? 2 : 1
      if (this.i >= s.length) throw new Unclear()
      this.i++
      return { unknown: true }
    }
    const m = /^\$([A-Za-z_]\w*|[0-9?!$#@*-])/.exec(s.slice(this.i, this.i + 200))
    this.i += m ? m[0].length : 1
    if (!m) return { lit: '$', quoted }
    return /^[A-Za-z_]/.test(m[1]) ? { name: m[1], quoted } : { unknown: true }
  }
}
