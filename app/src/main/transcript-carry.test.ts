import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { carryTranscript, projectKey } from './transcript-carry'

let projects: string
beforeEach(() => {
  projects = mkdtempSync(join(tmpdir(), 'carry-'))
})
afterEach(() => rmSync(projects, { recursive: true, force: true }))

const put = (cwd: string, sid: string, text: string, ageS = 0): void => {
  mkdirSync(join(projects, projectKey(cwd)), { recursive: true })
  const f = join(projects, projectKey(cwd), `${sid}.jsonl`)
  writeFileSync(f, text)
  const t = Date.now() / 1000 - ageS
  utimesSync(f, t, t)
}

describe('carryTranscript', () => {
  it('names folders as Claude Code does', () => {
    expect(projectKey('/Users/p/HOBBY/superagent/.worktrees/wt-mx4gd03d')).toBe(
      '-Users-p-HOBBY-superagent--worktrees-wt-mx4gd03d'
    )
  })
  it('puts the newest copy of the conversation where the new folder looks for it', () => {
    put('/p', 'abc-1', 'old', 100)
    put('/p/.worktrees/wt-old', 'abc-1', 'newest')
    const got = carryTranscript('abc-1', '/p/.worktrees/wt-new', projects)
    expect(got).toBe(join(projects, projectKey('/p/.worktrees/wt-new'), 'abc-1.jsonl'))
    expect(readFileSync(got!, 'utf8')).toBe('newest')
  })
  it('leaves one that is there alone, and does nothing for an unknown session', () => {
    put('/p', 'abc-2', 'mine')
    put('/q', 'abc-2', 'other')
    expect(carryTranscript('abc-2', '/p', projects)).toBeNull()
    expect(readFileSync(join(projects, projectKey('/p'), 'abc-2.jsonl'), 'utf8')).toBe('mine')
    expect(carryTranscript('nope', '/p', projects)).toBeNull()
    expect(carryTranscript('../etc', '/p', projects)).toBeNull()
  })
})
