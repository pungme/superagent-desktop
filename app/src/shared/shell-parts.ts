/**
 * A shell command cut into the simple commands it runs, for rules that look at what a command DOES
 * (the heavy-job gate, the shared node_modules step). Quoted text and heredoc bodies are blanked
 * first, so `git commit -m "npm test fix"` runs git, not npm. Each part is split into words with its
 * leading `VAR=value` assignments and wrappers (`time`, `nice`, `env`, `sudo`, `exec`) removed, and
 * the folder it runs in followed through `cd x &&` / `cd x;` / `(cd x && …)`.
 *
 * Not a shell parser: it errs toward finding a command (a word that only looks like one inside an
 * unusual construct may count). Pure.
 */
export interface ShellPart {
  /** The command's words, wrappers and assignments removed: ['npm', 'ci']. */
  words: string[]
  /** The folder it runs in, relative to where the command started ('.' when no cd came before). */
  dir: string
}

/** Blank out quoted strings and heredoc bodies (keeping their length does not matter). */
export function blankQuotes(command: string): string {
  let s = command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?:\n|$)/g, ' ')
  s = s.replace(/'[^']*'/g, "''").replace(/"(?:\\.|[^"\\])*"/g, '""')
  return s
}

const WRAPPERS = new Set(['time', 'nice', 'env', 'sudo', 'exec', 'command', 'nohup', 'caffeinate'])

export function shellParts(command: string): ShellPart[] {
  const text = blankQuotes(command.replace(/\\\n/g, ' '))
  const out: ShellPart[] = []
  let dir = '.'
  for (const raw of text.split(/&&|\|\||;|\||\n|\(|\)|`|\$\(/)) {
    const words = raw.trim().split(/\s+/).filter(Boolean)
    while (words.length && (/^\w+=/.test(words[0]) || WRAPPERS.has(words[0]))) {
      words.shift()
      // `nice -n 10 cmd`, `env -i cmd`: a wrapper's own options go too
      while (words.length && /^-/.test(words[0])) {
        words.shift()
        if (words.length && /^\d+$/.test(words[0])) words.shift()
      }
    }
    if (!words.length) continue
    if (words[0] === 'cd') {
      const to = words[1] ?? '~'
      dir = to.startsWith('/') ? to : dir === '.' ? to : `${dir}/${to}`
      continue
    }
    out.push({ words, dir })
  }
  return out
}

/** The folder a package manager is pointed at with --prefix / -C / --dir / --cwd, if any. */
export function prefixOf(words: string[]): string | null {
  for (let i = 1; i < words.length; i++) {
    const w = words[i]
    const m = /^--(?:prefix|dir|cwd)=(.+)$/.exec(w)
    if (m) return m[1]
    if ((w === '--prefix' || w === '-C' || w === '--dir' || w === '--cwd') && words[i + 1])
      return words[i + 1]
  }
  return null
}
