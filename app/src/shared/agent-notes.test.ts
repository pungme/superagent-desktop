import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  splitNotes,
  verifySplit,
  sections,
  slugOf,
  shortTitle,
  filesNamed,
  wasSplit,
  SPLIT_MARKER,
  KEEP_UNDER
} from './agent-notes'

const big = (n: number, word: string): string => Array.from({ length: n }, (_, i) => `${word} line ${i} with \`main/${word}.ts\`.`).join('\n')

const FIXTURE = [
  '# Working in this repo',
  '',
  'The Mac app.',
  '',
  '## Releasing — the version is the trigger',
  '',
  big(80, 'release'),
  '',
  '## The Terminal pane (2026-12-16, "a native terminal")',
  '',
  'The person\'s OWN shell beside the chat. `components/TerminalPane.tsx` draws.',
  big(60, 'terminal'),
  '',
  '```sh',
  '## not a heading inside a fence',
  '```',
  '',
  '## Tiny note',
  '',
  'Small.',
  '',
  '## Conductor (experimental)',
  '',
  'A project can have one Main chat.',
  '',
  '- Rows: `workspaces.conductorChatId`.',
  ...['Agent states are honest', 'A timed poll is a wait', 'Proactive close', 'Keeps sessions going', 'Wakes itself up'].flatMap(
    (t) => [`- **${t}** (2026-12-01, "why"): text about ${t}.`, `  ${big(120, t.split(' ')[0].toLowerCase())}`]
  ),
  ''
].join('\n')

describe('splitting a notes file', () => {
  const s = splitNotes(FIXTURE)!

  it('moves the big topics out word for word and loses no line', () => {
    expect(s).not.toBeNull()
    expect(verifySplit(FIXTURE, s)).toEqual([])
    expect(Buffer.byteLength(s.index)).toBeLessThan(Buffer.byteLength(FIXTURE) / 2)
  })

  it('keeps the working rules and small sections, rules first, then the index', () => {
    expect(s.index).toContain('## Releasing — the version is the trigger')
    expect(s.index).toContain('## Tiny note')
    expect(s.index.indexOf('## Releasing')).toBeLessThan(s.index.indexOf(SPLIT_MARKER))
    expect(wasSplit(s.index)).toBe(true)
  })

  it('gives each moved topic one index line with its path and the files it names', () => {
    expect(s.index).toMatch(/- \*\*The Terminal pane\*\* → `docs\/agent-notes\/the-terminal-pane\.md` \(\d+ KB\)\./)
    expect(s.index).toContain('components/TerminalPane.tsx')
    const f = s.files.find((x) => x.path === 'docs/agent-notes/the-terminal-pane.md')!
    expect(f.text.startsWith('# The Terminal pane (2026-12-16, "a native terminal")\n')).toBe(true)
    // A fenced "## " line is not a heading.
    expect(f.text).toContain('## not a heading inside a fence')
  })

  it('splits a big section of titled bullets into a folder with its own index', () => {
    const readme = s.files.find((x) => x.path === 'docs/agent-notes/conductor/README.md')!
    expect(readme.text).toContain('## Basics')
    expect(readme.text).toContain('- Rows: `workspaces.conductorChatId`.')
    expect(readme.text).toContain('`docs/agent-notes/conductor/proactive-close.md`')
    const poll = s.files.find((x) => x.path === 'docs/agent-notes/conductor/a-timed-poll-is-a-wait.md')!
    expect(poll.text).toContain('- **A timed poll is a wait** (2026-12-01, "why"): text about A timed poll is a wait.')
  })

  it('finds a topic by a file it names, as an agent would with rg', () => {
    const hit = s.files.filter((f) => f.text.includes('main/terminal.ts')).map((f) => f.path)
    expect(hit).toEqual(['docs/agent-notes/the-terminal-pane.md'])
  })

  it('reports a line that went missing', () => {
    const broken = { ...s, files: s.files.filter((f) => !f.path.endsWith('the-terminal-pane.md')) }
    expect(verifySplit(FIXTURE, broken).length).toBeGreaterThan(10)
  })

  it('has nothing to do for a file with only small sections', () => {
    expect(splitNotes('# A\n\n## B\n\nshort\n')).toBeNull()
    expect(KEEP_UNDER).toBeGreaterThan(500)
  })
})

describe('the helpers', () => {
  it('reads sections, names files and titles', () => {
    expect(sections('pre\n## A\nx\n## B\ny').sections.map((x) => x.heading)).toEqual(['A', 'B'])
    expect(shortTitle('Saved logins (2026-12-07, "like Muse")')).toBe('Saved logins')
    expect(shortTitle("Links and the agents' browser: Superagent's browser by default")).toBe("Links and the agents' browser")
    const taken = new Set<string>()
    expect(slugOf('The dot', taken)).toBe('the-dot')
    expect(slugOf('The dot', taken)).toBe('the-dot-2')
    expect(filesNamed('`a/b.ts` and `a/b.ts` then `c.css` and `notafile`')).toEqual(['a/b.ts', 'c.css'])
  })
})

// This repo's own notes, once split: every topic file the index names exists, and every file the
// index line names finds its topic again by a plain text search (what the rule tells agents to do).
const ROOT = join(__dirname, '..', '..', '..')
const MAIN = join(ROOT, 'CLAUDE.md')
describe.skipIf(!existsSync(MAIN) || !wasSplit(readFileSync(MAIN, 'utf8')))("this repo's CLAUDE.md", () => {
  const text = readFileSync(MAIN, 'utf8')
  const lines = text.split('\n').filter((l) => /^- \*\*.+\*\* → `docs\/agent-notes\//.test(l))
  it('is small and names every topic file, and each file exists', () => {
    expect(Buffer.byteLength(text)).toBeLessThan(60_000)
    expect(lines.length).toBeGreaterThan(10)
    for (const l of lines) {
      const p = l.match(/→ `([^`]+)`/)![1]
      expect(existsSync(join(ROOT, p)), p).toBe(true)
    }
  })
  it('finds each topic again from the files its line names', () => {
    for (const l of lines) {
      const p = l.match(/→ `([^`]+)`/)![1]
      const named = l.match(/Files: (.+)\.$/)?.[1].split(', ') ?? []
      const body = readFileSync(join(ROOT, p), 'utf8')
      for (const f of named) expect(body.includes(f) || p.endsWith('README.md'), `${f} in ${p}`).toBe(true)
    }
  })
})

describe('a file split before that grew again', () => {
  it('keeps its index section, adds the new topic to it and never reuses a topic name', () => {
    const first = splitNotes(FIXTURE)!
    const grown = `${first.index}\n## The Terminal pane again\n\n${big(80, 'terminal2')}\n`
    const again = splitNotes(grown, { taken: ['the-terminal-pane', 'conductor'] })!
    expect(again.index.match(new RegExp(SPLIT_MARKER, 'g'))?.length).toBe(1)
    expect(again.files.map((f) => f.path)).toEqual(['docs/agent-notes/the-terminal-pane-again.md'])
    expect(again.index).toContain('- **The Terminal pane** → `docs/agent-notes/the-terminal-pane.md`')
    expect(again.index).toContain('- **The Terminal pane again** → `docs/agent-notes/the-terminal-pane-again.md`')
    expect(verifySplit(grown, again)).toEqual([])
  })
})
