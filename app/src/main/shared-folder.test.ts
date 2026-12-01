import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { claudeEditedPaths, parsePorcelainZ, sharedCheckouts } from './shared-folder'

let dir = ''
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

describe('shared folder reading', () => {
  it('parses porcelain -z, renames by their new name', () => {
    expect(parsePorcelainZ(' M a.ts\0?? new dir/\0R  b.ts\0old b.ts\0')).toEqual([
      'a.ts',
      'new dir/',
      'b.ts'
    ])
  })

  it('a folder of repos: each repo in it, never links or dot folders', () => {
    dir = mkdtempSync(join(tmpdir(), 'shared-'))
    mkdirSync(join(dir, 'desk', '.git'), { recursive: true })
    mkdirSync(join(dir, 'ios', '.git'), { recursive: true })
    mkdirSync(join(dir, '.worktrees', 'x', '.git'), { recursive: true })
    mkdirSync(join(dir, 'notes'))
    expect(sharedCheckouts(dir)).toEqual([join(dir, 'desk'), join(dir, 'ios')])
  })

  it('reads Edit / Write / NotebookEdit paths from Claude Code session logs', async () => {
    dir = mkdtempSync(join(tmpdir(), 'logs-'))
    mkdirSync(join(dir, '-p-proj'))
    const use = (name: string, input: object): string =>
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name, input }] }
      })
    writeFileSync(
      join(dir, '-p-proj', 'sess-1.jsonl'),
      [
        use('Read', { file_path: '/p/proj/read-only.ts' }),
        use('Edit', { file_path: '/p/proj/a.ts' }),
        use('Write', { file_path: '/p/proj/b.ts' }),
        use('NotebookEdit', { notebook_path: '/p/proj/n.ipynb' }),
        'not json "tool_use" "Edit"'
      ].join('\n')
    )
    expect((await claudeEditedPaths(['sess-1'], dir))?.sort()).toEqual([
      '/p/proj/a.ts',
      '/p/proj/b.ts',
      '/p/proj/n.ipynb'
    ])
    expect(await claudeEditedPaths(['missing'], dir)).toBeNull()
  })
})
