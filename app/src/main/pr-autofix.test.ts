import { afterEach, describe, expect, it } from 'vitest'
import { failedLog, ghReady, prFacts, setGhRunner } from './pr-autofix'

const view = JSON.stringify({ number: 3, state: 'OPEN', isDraft: false, isCrossRepository: false, headRefName: 'fix', headRefOid: 'abc', baseRefName: 'main' })
const checks = JSON.stringify([{ bucket: 'fail', name: 'build', state: 'FAILURE', link: 'https://github.com/o/r/actions/runs/99/job/1' }])

afterEach(() => setGhRunner(null))

describe('gh runner', () => {
  it('reads facts from gh output, tolerating gh pr checks exit 1, and caches 60 s', async () => {
    let calls = 0
    setGhRunner(async (_b, args) => {
      calls++
      if (args[1] === 'view') return { code: 0, out: view }
      return { code: 1, out: checks }
    })
    const f = await prFacts('/r', 3, 1000)
    expect(f).toMatchObject({ pr: 3, checks: 'fail', headRef: 'fix', failed: [{ name: 'build', runId: '99' }] })
    await prFacts('/r', 3, 30_000)
    expect(calls).toBe(2)
    await prFacts('/r', 3, 70_000)
    expect(calls).toBe(4)
  })
  it('gh missing: ghReady says so, facts are null, no throw', async () => {
    setGhRunner(async () => null)
    const r = await ghReady('/r')
    expect(r).toMatchObject({ ok: false, why: 'missing' })
    expect(await prFacts('/r', 3, 1)).toBeNull()
  })
  it('signed out', async () => {
    setGhRunner(async () => ({ code: 1, out: 'not logged in' }))
    expect(await ghReady('/r')).toMatchObject({ ok: false, why: 'signed-out' })
  })
  it('reads the failed log of the run id', async () => {
    const seen: string[][] = []
    setGhRunner(async (_b, args) => {
      seen.push(args)
      return { code: 0, out: 'FAIL boom' }
    })
    const log = await failedLog('/r', { failed: [{ name: 'b', link: '', runId: '99' }] } as never)
    expect(log).toBe('FAIL boom')
    expect(seen[0]).toEqual(['run', 'view', '99', '--log-failed'])
  })
})

import { fixerBeforeShell, fixerBeforeWrite, forgetFixer, registerFixerFromBrief } from './pr-autofix'
import { fixerBrief } from '../shared/pr-autofix'

describe('fixer chats', () => {
  it('a marked brief arms the guard for that chat only', () => {
    const brief = fixerBrief({ pr: 7, headRef: 'fix', head: 'abcdef0', failed: [] } as never, 1)
    expect(registerFixerFromBrief('c1', brief)).toBe(true)
    expect(registerFixerFromBrief('c2', 'just a normal task')).toBe(false)
    const bash = (c: string, id: string): string | null => fixerBeforeShell('Bash', { command: c }, id)
    expect(bash('git push origin HEAD:fix', 'c1')).toBeNull()
    expect(bash('git push --force origin HEAD:fix', 'c1')).toMatch(/Blocked by Superagent/)
    expect(bash('gh pr merge 7', 'c1')).toMatch(/Blocked/)
    expect(bash('gh pr merge 7', 'c2')).toBeNull()
    expect(fixerBeforeWrite('Edit', { file_path: '/r/.github/workflows/ci.yml' }, 'c1')).toMatch(/CI config/)
    expect(fixerBeforeWrite('Edit', { file_path: '/r/src/a.ts' }, 'c1')).toBeNull()
    forgetFixer('c1')
    expect(bash('gh pr merge 7', 'c1')).toBeNull()
  })
})
