import { describe, expect, it } from 'vitest'
import { buildTree, fileKind, hasThumbnail, splitName, type TreeNode } from './file-tree'

const flat = (nodes: TreeNode[]): string[] =>
  nodes.flatMap((n) => [n.dir ? `${n.path}/` : n.path, ...flat(n.children)])

describe('buildTree', () => {
  it('puts folders first, each group by name, and keeps empty folders', () => {
    const tree = buildTree(['b.txt', 'src/', 'src/a.ts', 'src/lib/z.ts', 'a.txt', 'empty/'])
    expect(flat(tree)).toEqual([
      'empty/',
      'src/',
      'src/lib/',
      'src/lib/z.ts',
      'src/a.ts',
      'a.txt',
      'b.txt'
    ])
  })

  it('names a folder once whether it was listed or only inferred', () => {
    expect(flat(buildTree(['x/y.ts', 'x/', 'x/z.ts']))).toEqual(['x/', 'x/y.ts', 'x/z.ts'])
  })

  it('takes a full listing in one folder', () => {
    const paths = Array.from({ length: 8000 }, (_, i) => `many/f${String(i).padStart(4, '0')}`)
    expect(buildTree(paths)[0].children).toHaveLength(8000)
  })
})

describe('fileKind', () => {
  it('reads the extension, or a well-known whole name', () => {
    expect(
      [
        'a.TSX',
        'README.md',
        'x.png',
        'x.pdf',
        'x.json',
        'x.mov',
        'x.tar.gz',
        'Makefile',
        'LICENSE',
        'ts'
      ].map(fileKind)
    ).toEqual([
      'code',
      'text',
      'image',
      'pdf',
      'data',
      'media',
      'archive',
      'code',
      'other',
      'other'
    ])
  })

  it('asks a thumbnail only of PNG and JPEG', () => {
    expect(['a.png', 'a.JPG', 'a.jpeg', 'a.gif', 'a.svg', 'png'].map(hasThumbnail)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false
    ])
  })
})

describe('splitName', () => {
  it('leaves short names whole and keeps the end of long ones', () => {
    expect(splitName('index.ts')).toEqual(['index.ts', ''])
    const [head, tail] = splitName('superagent-accounts-twitter.png')
    expect(head + tail).toBe('superagent-accounts-twitter.png')
    expect(tail).toBe('witter.png')
  })

  it('does not cut an emoji in half', () => {
    const name = `${'a'.repeat(20)}😀123456789`
    expect(splitName(name)[1]).toBe('😀123456789')
  })
})
