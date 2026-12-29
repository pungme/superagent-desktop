import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { EDIT_MAX_BYTES, editablePath, openForEdit, saveEdit } from './phone-files'

let root = ''
let project = ''
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'sa-phone-files-')))
  project = join(root, 'project')
  mkdirSync(join(project, '.git', 'hooks'), { recursive: true })
  mkdirSync(join(project, 'src'))
  writeFileSync(join(project, 'src', 'a.ts'), 'one\n')
  writeFileSync(join(root, 'secret.txt'), 'no\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const opened = (path: string): { text: string; rev: string } => {
  const r = openForEdit(path)
  if (!r.ok) throw new Error(r.why)
  return r
}

describe('which file a phone may write', () => {
  it('takes the project’s own files and nothing outside it', () => {
    expect(editablePath([project], 'src/a.ts')).toBe(join(project, 'src', 'a.ts'))
    expect(editablePath([project], '../secret.txt')).toBeNull()
    expect(editablePath([project], 'src/../../secret.txt')).toBeNull()
    expect(editablePath([project], join(root, 'secret.txt'))).toBeNull()
    expect(editablePath([project], 'not-there.ts')).toBeNull()
    expect(editablePath([project], '')).toBeNull()
    expect(editablePath([], 'src/a.ts')).toBeNull()
  })
  it('is not led out of the project by a link', () => {
    symlinkSync(join(root, 'secret.txt'), join(project, 'link.txt'))
    symlinkSync(root, join(project, 'up'))
    expect(editablePath([project], 'link.txt')).toBeNull()
    expect(editablePath([project], 'up/secret.txt')).toBeNull()
  })
  it('is not fooled by a folder whose name starts the same', () => {
    mkdirSync(join(root, 'project-2'))
    writeFileSync(join(root, 'project-2', 'b.ts'), 'x')
    expect(editablePath([project], '../project-2/b.ts')).toBeNull()
  })
  it('follows a chat’s copy’s link into the project itself', () => {
    const copy = join(root, 'copy')
    mkdirSync(copy)
    symlinkSync(join(project, 'src'), join(copy, 'src'))
    expect(editablePath([copy, project], 'src/a.ts')).toBe(join(project, 'src', 'a.ts'))
    expect(editablePath([copy], 'src/a.ts')).toBeNull()
  })
  it('never touches git’s own files', () => {
    writeFileSync(join(project, '.git', 'config'), '[core]\n')
    symlinkSync(join(project, '.git'), join(project, 'g'))
    expect(editablePath([project], '.git/config')).toBeNull()
    expect(editablePath([project], '.GIT/config')).toBeNull()
    expect(editablePath([project], 'g/config')).toBeNull()
  })
})

describe('saving', () => {
  const file = (): string => join(project, 'src', 'a.ts')
  it('goes into the file that was opened, never one with the same text elsewhere', () => {
    const twin = join(root, 'twin.ts')
    writeFileSync(twin, 'one\n')
    const { rev } = opened(file())
    for (const text of ['two\n', 'one\n'])
      expect(saveEdit(twin, rev, text)).toEqual({ saved: false, reason: 'gone' })
    expect(readFileSync(twin, 'utf8')).toBe('one\n')
  })

  it('writes what was typed, and again from the version it answered', () => {
    const a = opened(file())
    const r = saveEdit(file(), a.rev, 'two\n')
    expect(r.saved).toBe(true)
    expect(readFileSync(file(), 'utf8')).toBe('two\n')
    expect(r.saved && r.rev).toBe(opened(file()).rev)
    expect(saveEdit(file(), r.saved ? r.rev : '', 'three\n').saved).toBe(true)
    expect(readdirSync(join(project, 'src'))).toEqual(['a.ts'])
  })
  it('never replaces a newer version, and leaves nothing beside it', () => {
    const a = opened(file())
    writeFileSync(file(), 'an agent wrote this\n')
    expect(saveEdit(file(), a.rev, 'mine\n')).toEqual({ saved: false, reason: 'changed' })
    expect(readFileSync(file(), 'utf8')).toBe('an agent wrote this\n')
    expect(readdirSync(join(project, 'src'))).toEqual(['a.ts'])
  })
  it('does not bring back a file that was deleted', () => {
    const a = opened(file())
    unlinkSync(file())
    expect(saveEdit(file(), a.rev, 'mine\n')).toEqual({ saved: false, reason: 'gone' })
    expect(readdirSync(join(project, 'src'))).toEqual([])
  })
  it('takes a save sent again after its answer was lost', () => {
    const a = opened(file())
    const first = saveEdit(file(), a.rev, 'two\n')
    expect(saveEdit(file(), a.rev, 'two\n')).toEqual(first)
    expect(saveEdit(file(), a.rev, 'three\n')).toEqual({ saved: false, reason: 'changed' })
  })
  it('keeps a script runnable', () => {
    chmodSync(file(), 0o755)
    saveEdit(file(), opened(file()).rev, '#!/bin/sh\n')
    expect(statSync(file()).mode & 0o777).toBe(0o755)
  })
  it('keeps Windows line ends, and does not add them to a file that mixes both', () => {
    writeFileSync(file(), 'a\r\nb\r\n')
    const a = opened(file())
    expect(a.text).toBe('a\nb\n')
    saveEdit(file(), a.rev, 'a\nnew\nb\n')
    expect(readFileSync(file(), 'utf8')).toBe('a\r\nnew\r\nb\r\n')
    writeFileSync(file(), 'a\r\nb\n')
    const b = opened(file())
    expect(b.text).toBe('a\r\nb\n')
    saveEdit(file(), b.rev, b.text + 'c\n')
    expect(readFileSync(file(), 'utf8')).toBe('a\r\nb\nc\n')
  })
  it('does not open what it could not give back as it was', () => {
    writeFileSync(file(), Buffer.from([0x63, 0x61, 0x66, 0xe9]))
    expect(openForEdit(file()).ok).toBe(false)
    writeFileSync(file(), Buffer.from([0x61, 0, 0x62]))
    expect(openForEdit(file()).ok).toBe(false)
    writeFileSync(file(), 'x'.repeat(EDIT_MAX_BYTES + 1))
    expect(openForEdit(file()).ok).toBe(false)
    expect(openForEdit(join(project, 'src')).ok).toBe(false)
    expect(openForEdit(join(project, 'gone')).ok).toBe(false)
  })
  it('keeps a byte order mark', () => {
    writeFileSync(file(), '\ufeffhello\n')
    const a = opened(file())
    saveEdit(file(), a.rev, a.text.replace('hello', 'bye'))
    expect(readFileSync(file()).subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
  })
})
