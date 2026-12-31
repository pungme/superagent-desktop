import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  shell: {},
  nativeImage: {}
}))

import { readTextFile, resolveInside } from './files'

describe('resolveInside', () => {
  it('keeps a phone inside the project folder', () => {
    expect(resolveInside('/p/app', 'src/index.ts')).toBe('/p/app/src/index.ts')
    expect(resolveInside('/p/app', '.')).toBe('/p/app')
    expect(resolveInside('/p/app', './a/../b')).toBe('/p/app/b')
    expect(resolveInside('/p/app', '../secrets')).toBeNull()
    expect(resolveInside('/p/app', '/etc/passwd')).toBeNull()
    // A sibling whose name merely starts with the root is not inside it.
    expect(resolveInside('/p/app', '../app2/x')).toBeNull()
  })
})

describe('an image named in a reply', () => {
  it('finds it on disk from a path, a file URL, ~ or the chat folder', async () => {
    const { localImagePath } = await import('./files')
    const { homedir } = await import('os')
    expect(localImagePath('/tmp/a b/shot.png')).toBe('/tmp/a b/shot.png')
    expect(localImagePath('file:///tmp/a%20b/shot.png')).toBe('/tmp/a b/shot.png')
    expect(localImagePath('/tmp/a%20b/shot.png')).toBe('/tmp/a b/shot.png')
    expect(localImagePath('~/Desktop/x.png')).toBe(`${homedir()}/Desktop/x.png`)
    expect(localImagePath('test-results/1.png', '/Users/me/proj')).toBe(
      '/Users/me/proj/test-results/1.png'
    )
    // Relative with nowhere to look from, and anything on the web: not ours.
    expect(localImagePath('shots/1.png')).toBeNull()
    expect(localImagePath('https://example.com/x.png')).toBeNull()
    expect(localImagePath('data:image/png;base64,AAAA')).toBeNull()
  })

  // The phone reads files through the project, and a screenshot is usually
  // saved outside it: on the phone the picture never loaded.
  it('lets the phone have one from outside the project, when a reply in the chat names it', async () => {
    const { replyImagePath } = await import('./files')
    const reply =
      'Here it is:\n\n![The new header](/tmp/pv/header.png)\n\nand ![b](<~/My Shots/b.png>)'
    const said = (text: string): boolean => reply.includes(text)
    expect(replyImagePath('/tmp/pv/header.png', '/Users/me/proj', said)).toBe('/tmp/pv/header.png')
    const { homedir } = await import('os')
    expect(replyImagePath('~/My Shots/b.png', '/Users/me/proj', said)).toBe(
      `${homedir()}/My Shots/b.png`
    )
    // A path no reply named, and one named only in passing, stay out of reach.
    expect(replyImagePath('/tmp/pv/other.png', '/Users/me/proj', said)).toBeNull()
    expect(
      replyImagePath('/tmp/x.png', '/Users/me/proj', (t) => 'I saved /tmp/x.png'.includes(t))
    ).toBeNull()
    // Only pictures: a reply that links a key file does not hand it over.
    expect(
      replyImagePath('/Users/me/.ssh/id_rsa', '/Users/me/proj', (t) =>
        '![k](/Users/me/.ssh/id_rsa)'.includes(t)
      )
    ).toBeNull()
  })
})

describe('the async file list', () => {
  it('lists exactly what the synchronous walk lists, budget and links included', async () => {
    const { listProjectFiles, listProjectFilesAsync } = await import('./files')
    const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const root = mkdtempSync(join(tmpdir(), 'cove-list-'))
    try {
      for (let d = 0; d < 6; d++) {
        mkdirSync(join(root, `d${d}`, 'deep', 'er'), { recursive: true })
        for (let f = 0; f < 5; f++) writeFileSync(join(root, `d${d}`, `f${f}.ts`), 'x')
        writeFileSync(join(root, `d${d}`, 'deep', 'er', 'z.md'), 'x')
      }
      mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
      writeFileSync(join(root, 'node_modules', 'pkg', 'i.js'), 'x')
      symlinkSync(join(root, 'd0'), join(root, 'link'))
      symlinkSync(join(root, 'gone'), join(root, 'dangling'))
      for (const max of [8000, 20, 7]) {
        expect(await listProjectFilesAsync(root, max)).toEqual(listProjectFiles(root, max))
      }
      expect(listProjectFiles(root)).toContain('d3/deep/er/z.md')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('a reply picture the phone asks for after its file is gone', () => {
  it('gets the copy kept when the reply was recorded, never a file nobody named', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const { phoneFilePath } = await import('./files')
    const { setShownImagesRoot, keepShownImage } = await import('./shown-images')
    setShownImagesRoot(mkdtempSync(join(tmpdir(), 'phone-kept-')))
    const project = mkdtempSync(join(tmpdir(), 'phone-proj-'))
    const dir = join(project, '.worktrees', 'wt-x', '.superagent', 'spine')
    mkdirSync(dir, { recursive: true })
    const shot = join(dir, 'after-light.png')
    writeFileSync(shot, 'png')
    keepShownImage(shot, 1, () => Buffer.from('jpeg'))
    const said = (t: string): boolean => t === `](${shot}`
    // While the file is there, the phone gets the file.
    expect(phoneFilePath(project, shot, said)).toBe(shot)
    rmSync(join(project, '.worktrees', 'wt-x', '.superagent'), { recursive: true })
    const kept = phoneFilePath(project, shot, said)!
    expect(kept).not.toBe(shot)
    expect(kept.endsWith('.jpg')).toBe(true)
    // A picture no reply of this chat named gets no copy, even if one exists.
    expect(phoneFilePath(project, shot, () => false)).toBe(shot)
    expect(phoneFilePath(project, shot)).toBe(shot)
  })
})

describe('readTextFile and encodings', () => {
  it('refuses a file that is not UTF-8, so it is never edited and written back damaged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cove-enc-'))
    try {
      const latin1 = join(dir, 'export.csv')
      writeFileSync(latin1, Buffer.from('name;city\nRen\xe9;Z\xfcrich\n', 'latin1'))
      expect(readTextFile(latin1)).toBeNull()
      const utf8 = join(dir, 'fine.csv')
      writeFileSync(utf8, '\uFEFFname;city\nRené;Zürich\n')
      expect(readTextFile(utf8)).toBe('\uFEFFname;city\nRené;Zürich\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
