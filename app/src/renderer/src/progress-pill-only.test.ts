import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { expect, it } from 'vitest'

/**
 * An agent card's progress is the status pill itself (ProgressPill, "D · Pill is the meter").
 * The old mini bar with a "56%" row beside it (ProgressInline, `.ap-inline`) came back once in the
 * compact column beside the browser pane; no layout may draw it again.
 */
const dir = join(__dirname, 'components')
const files = readdirSync(dir).filter((f) => /\.(tsx|css)$/.test(f))
const read = (f: string): string => readFileSync(join(dir, f), 'utf8')

it('no layout draws the old mini bar and percentage row', () => {
  for (const f of files) {
    const src = read(f)
    expect(src, f).not.toMatch(/ProgressInline|ap-inline/)
  }
})

it('the cards of the list and of the compact column both draw the meter pill', () => {
  const panel = read('ConductorPanel.tsx')
  expect(panel.match(/<ProgressPill\b/g)?.length).toBe(2)
  // Neither card variant renders a bare "NN%" next to a bar of its own.
  expect(panel).not.toMatch(/agent-progress-bar/)
})

it('only ProgressPill prints a card percentage', () => {
  const holders = files.filter((f) => f.endsWith('.tsx') && /data-testid="agent-progress"/.test(read(f)))
  expect(holders.sort()).toEqual(['AgentProgress.tsx'])
  const prog = read('AgentProgress.tsx')
  expect(prog.match(/>\s*\{progress\.pct\}%/g)?.length).toBe(1)
})
