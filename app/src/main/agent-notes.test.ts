import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkLeanNotes, findNotes, prepareSplit } from './agent-notes'
import { LEAN_NOTES_KEY, NOTES_MAX_BYTES, verifySplit } from '../shared/agent-notes'

const section = (name: string, n: number): string =>
  `## ${name} (2026-12-01)\n\n${Array.from({ length: n }, (_, i) => `${name} rule ${i}: see \`main/${name.toLowerCase().replace(/\W+/g, '-')}.ts\`.`).join('\n')}\n`

function bigNotes(): string {
  return ['# Working in this repo', '', 'The app.', '', section('Releasing', 10), ...['Terminal pane', 'Saved logins', 'Computer use', 'Remote control', 'Accounts'].map((s) => section(s, 220))].join('\n')
}

function project(): { root: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), 'lean-'))
  const repo = join(root, 'app-repo')
  mkdirSync(join(root, '.git', 'info'), { recursive: true })
  mkdirSync(repo)
  writeFileSync(join(repo, 'CLAUDE.md'), bigNotes())
  writeFileSync(join(root, 'CLAUDE.md'), '# Small\n\nshort\n')
  mkdirSync(join(root, 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(root, 'node_modules', 'CLAUDE.md'), bigNotes())
  return { root, repo }
}

function deps(over: Partial<Parameters<typeof checkLeanNotes>[2]> = {}) {
  const kv = new Map<string, string>()
  const told: string[] = []
  return {
    kv,
    told,
    d: {
      kvGet: (k: string) => kv.get(k) ?? null,
      kvSet: (k: string, v: string) => void kv.set(k, v),
      tellMain: async (_ws: string, text: string) => {
        told.push(text)
        return true
      },
      sharedProbe: () => false,
      now: () => 1_000,
      ...over
    }
  }
}

describe('the Conductor keeps instruction files lean', () => {
  let p: { root: string; repo: string }
  beforeEach(() => {
    p = project()
  })

  it('finds notes at the root and one folder down, never in node_modules', () => {
    const found = findNotes(p.root).map((f) => f.path.replace(p.root, ''))
    expect(found.sort()).toEqual(['/CLAUDE.md', '/app-repo/CLAUDE.md'])
  })

  it('prepares a split that keeps every line, outside the repository, and keeps .superagent out of git', () => {
    const prep = prepareSplit(p.root, join(p.repo, 'CLAUDE.md'))!
    expect(prep.dir).toBe(join(p.root, '.superagent', 'agent-notes-split', 'app-repo__CLAUDE'))
    const index = readFileSync(join(prep.dir, 'CLAUDE.md'), 'utf8')
    expect(index).toContain('## Releasing (2026-12-01)')
    expect(existsSync(join(prep.dir, 'docs/agent-notes/terminal-pane.md'))).toBe(true)
    const old = readFileSync(join(p.repo, 'CLAUDE.md'), 'utf8')
    const files = ['terminal-pane', 'saved-logins', 'computer-use', 'remote-control', 'accounts'].map((n) => ({
      path: `docs/agent-notes/${n}.md`,
      text: readFileSync(join(prep.dir, `docs/agent-notes/${n}.md`), 'utf8')
    }))
    expect(verifySplit(old, { index, files })).toEqual([])
    // The repository itself is untouched.
    expect(old).toBe(bigNotes())
    expect(readFileSync(join(p.root, '.git', 'info', 'exclude'), 'utf8')).toContain('.superagent/')
  })

  it('tells Main once to start a builder with the prepared brief, then not again', async () => {
    const { d, told, kv } = deps()
    const did = await checkLeanNotes('ws1', p.root, d)
    expect(did).toMatch(/^lean-notes app-repo\/CLAUDE\.md \d+$/)
    expect(told).toHaveLength(1)
    expect(told[0]).toMatch(/^\[Superagent\] Lean notes: app-repo\/CLAUDE\.md is \d+ KB/)
    expect(told[0]).toContain('Start one builder agent now')
    expect(told[0]).toContain('do not ask the person')
    expect(told[0]).toContain(join(p.root, '.superagent', 'agent-notes-split', 'app-repo__CLAUDE'))
    expect(told[0]).toContain('never reword, shorten or drop the moved text')
    expect([...kv.keys()].some((k) => k.startsWith('agentNotes.offered:'))).toBe(true)
    expect(await checkLeanNotes('ws1', p.root, d)).toBeNull()
    expect(told).toHaveLength(1)
  })

  it('asks the person first for a file other people edit too', async () => {
    const { d, told } = deps({ sharedProbe: () => true })
    await checkLeanNotes('ws1', p.root, d)
    expect(told[0]).toContain('other people edit it too')
    expect(told[0]).toContain('Ask the person once')
    expect(told[0]).not.toContain('Start one builder agent now')
  })

  it('offers again only when the file grew by half or two weeks passed', async () => {
    const { d, told } = deps()
    await checkLeanNotes('ws1', p.root, d)
    writeFileSync(join(p.repo, 'CLAUDE.md'), bigNotes() + section('More', 50))
    expect(await checkLeanNotes('ws1', p.root, d)).toBeNull()
    expect(await checkLeanNotes('ws1', p.root, { ...d, now: () => 1_000 + 15 * 24 * 3600_000 })).not.toBeNull()
    expect(told).toHaveLength(2)
  })

  it('does nothing when switched off, or when the notice did not reach Main', async () => {
    const off = deps()
    off.kv.set(LEAN_NOTES_KEY, '0')
    expect(await checkLeanNotes('ws1', p.root, off.d)).toBeNull()
    expect(off.told).toHaveLength(0)
    const lost = deps({ tellMain: async () => false })
    expect(await checkLeanNotes('ws1', p.root, lost.d)).toBeNull()
    // Not marked, so the next pass tries again.
    expect([...lost.kv.keys()]).toEqual([])
  })

  it('leaves a big file alone when splitting would not make it small', async () => {
    writeFileSync(join(p.repo, 'CLAUDE.md'), `# One block\n\n${'x'.repeat(NOTES_MAX_BYTES + 5000)}\n`)
    const { d, told, kv } = deps()
    expect(await checkLeanNotes('ws1', p.root, d)).toBeNull()
    expect(told).toHaveLength(0)
    expect([...kv.keys()]).toHaveLength(1)
  })
})
