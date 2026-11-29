import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import postcss from 'postcss'

/**
 * main.css is one 20k-line file many agents edit at once. Beta.78 shipped with an @media that was
 * never closed: every rule after it was swallowed and the Conductor list rendered as raw grey HTML
 * buttons. A stylesheet that does not parse, or whose top-level at-rules do not start at depth 0,
 * fails the build here.
 */
const FILES = [
  'main.css',
  'polish.css',
  '../components/agent-state.css',
  '../components/approval-ask.css',
  '../components/conductor-watches.css',
  '../components/mac-status.css',
  '../components/agent-filters.css',
  '../components/agent-cards.css',
  '../components/agent-limit.css',
  '../components/card-motion.css',
  '../components/conductor-wires.css',
  '../components/conductor-compact.css'
]

/** Strip comments and strings so braces inside them do not count. */
function bare(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""')
}

describe.each(FILES)('%s', (name) => {
  const FILE = join(__dirname, name)
  const css = readFileSync(FILE, 'utf8')

  it('parses as CSS (no unclosed block, no stray brace)', () => {
    expect(() => postcss.parse(css, { from: FILE })).not.toThrow()
  })

  it('has balanced braces', () => {
    const t = bare(css)
    expect(t.split('{').length - 1).toBe(t.split('}').length - 1)
  })

  it('never leaves a block open when a column-0 at-rule or rule starts', () => {
    // Every file's own top level is column 0. If one starts while a brace is still open, the
    // block above it was never closed (the beta.78 failure) and everything below is swallowed.
    const lines = bare(css).split('\n')
    let depth = 0
    const bad: string[] = []
    lines.forEach((line, i) => {
      if (
        depth !== 0 &&
        /^(@(media|keyframes|container|supports|font-face|layer)\b|[.#:a-zA-Z*[][^\s{}]*[^{}]*\{\s*$)/.test(
          line
        )
      ) {
        bad.push(`line ${i + 1} starts at depth ${depth}: ${line.trim().slice(0, 60)}`)
      }
      for (const c of line) {
        if (c === '{') depth++
        else if (c === '}') depth--
      }
    })
    expect(bad.slice(0, 5)).toEqual([])
    expect(depth).toBe(0)
  })
})
