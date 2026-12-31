import { describe, expect, it } from 'vitest'
import { history, indentLess, indentMore, insertNewlineAndIndent, undo } from '@codemirror/commands'
import { EditorState, type StateCommand, type Transaction } from '@codemirror/state'
import { languageFor } from './code-language'
import { HEAVY_LINE, changeBetween, indentOf, isHeavy, lineBreakOf } from './code-document'
import { outsideChange, textSettings } from './code-setup'
import { isTypingIn } from './typing'

const open = async (path: string, doc: string, at = doc.length): Promise<EditorState> => {
  const lang = languageFor(path)
  return EditorState.create({
    doc,
    selection: { anchor: at },
    extensions: [textSettings(doc, lang.indent), history(), lang.load ? await lang.load() : []]
  })
}
const run = (state: EditorState, command: StateCommand): EditorState => {
  let next = state
  command({ state, dispatch: (tr: Transaction) => (next = tr.state) })
  return next
}

const FILES: Record<string, string> = {
  'a.swift': 'Swift',
  'a.ts': 'TypeScript',
  'a.tsx': 'TypeScript',
  'a.js': 'JavaScript',
  'a.py': 'Python',
  'a.go': 'Go',
  'a.rs': 'Rust',
  'a.kt': 'Kotlin',
  'a.java': 'Java',
  'a.c': 'C',
  'a.cpp': 'C++',
  'a.cs': 'C#',
  'a.rb': 'Ruby',
  'a.php': 'PHP',
  'a.sql': 'SQL',
  'a.sh': 'Shell',
  'a.yaml': 'YAML',
  'a.toml': 'TOML',
  'a.json': 'JSON',
  'a.html': 'HTML',
  'a.css': 'CSS',
  'a.md': 'Markdown',
  Dockerfile: 'Dockerfile'
}

describe('languages', () => {
  it('knows and loads each of the common ones', async () => {
    for (const [path, label] of Object.entries(FILES)) {
      const lang = languageFor(`/p/${path}`)
      expect(lang.label, path).toBe(label)
      expect(await lang.load!(), path).toBeTruthy()
    }
  })
  it('leaves an unknown type as plain text', () => {
    expect(languageFor('/p/a.xyz').load).toBeUndefined()
    expect(languageFor('/p/notes.txt')).toMatchObject({ label: 'Plain Text', prose: true })
    expect(languageFor('/p/constructor').load).toBeUndefined()
  })
})

describe('Return keeps the indent', () => {
  // [file, a line that is indented and opens nothing]
  const LINES: [string, string][] = [
    ['a.swift', 'func f() {\n    let a = 1'],
    ['a.ts', 'function f() {\n  const a = 1'],
    ['a.py', 'def f():\n    a = 1'],
    ['a.go', 'func f() {\n\ta := 1'],
    ['a.rs', 'fn f() {\n    let a = 1;'],
    ['a.kt', 'fun f() {\n    val a = 1'],
    ['a.java', 'class A {\n    int a = 1;'],
    ['a.c', 'int f() {\n    int a = 1;'],
    ['a.cs', 'class A {\n    int a = 1;'],
    ['a.rb', 'def f\n  a = 1'],
    ['a.php', '<?php\nfunction f() {\n    $a = 1;'],
    ['a.sql', 'select\n  a,'],
    ['a.sh', 'f() {\n  a=1'],
    ['a.yaml', 'a:\n  b: 1'],
    ['a.toml', '[a]\n  b = 1'],
    ['a.json', '{\n  "a": 1,'],
    ['a.html', '<div>\n  <p>a</p>'],
    ['a.css', 'a {\n  color: red;'],
    ['Dockerfile', 'RUN a \\\n  b'],
    ['a.xyz', 'a\n  b']
  ]
  it.each(LINES)('%s', async (path, doc) => {
    const next = run(await open(path, doc), insertNewlineAndIndent)
    const indent = /[ \t]*/.exec(doc.split('\n').at(-1)!)![0]
    expect(next.doc.toString()).toBe(`${doc}\n${indent}`)
  })
})

describe('Tab and Shift-Tab', () => {
  it('indent and outdent by what the file uses', async () => {
    const tabbed = await open('a.ts', 'a {\n\tb\n}\nc', 9)
    expect(run(tabbed, indentMore).doc.toString()).toBe('a {\n\tb\n}\n\tc')
    const four = await open('a.ts', 'a {\n    b\n}', 8)
    expect(run(four, indentMore).doc.toString()).toBe('a {\n        b\n}')
    expect(run(four, indentLess).doc.toString()).toBe('a {\nb\n}')
  })
  it('reads the file’s indent, past comment stars', () => {
    expect(indentOf('/**\n * a\n */\n  b\n    c', '    ')).toBe('  ')
    expect(indentOf('a\nb', '    ')).toBe('    ')
  })
})

describe('line endings', () => {
  it('writes CRLF files back with CRLF', async () => {
    const text = 'a\r\nb\r\n'
    expect(lineBreakOf(text)).toBe('\r\n')
    expect((await open('a.ts', text, 0)).sliceDoc()).toBe(text)
    expect(lineBreakOf('a\r\nb\n')).toBe('\n')
  })
})

describe('a change from disk', () => {
  it('replaces only what differs and is not undone by ⌘Z', async () => {
    let state = await open('a.ts', 'one\ntwo\nthree\n', 0)
    state = state.update({ changes: { from: 0, insert: 'MINE ' }, userEvent: 'input' }).state
    state = state.update(outsideChange(state, 'MINE one\nAGENT\nthree\n')!).state
    expect(state.doc.toString()).toBe('MINE one\nAGENT\nthree\n')
    expect(run(state, undo).doc.toString()).toBe('one\nAGENT\nthree\n')
  })
  it('starts over when the line endings changed', async () => {
    expect(outsideChange(await open('a.ts', 'a\nb'), 'a\r\nb')).toBeNull()
  })
  it('finds the smallest replacement', () => {
    expect(changeBetween('aaa', 'aaaa')).toEqual({ from: 3, to: 3, insert: 'a' })
    expect(changeBetween('abc', 'abc')).toEqual({ from: 3, to: 3, insert: '' })
  })
})

describe('big files', () => {
  it('are plain when huge or on one enormous line', () => {
    expect(isHeavy('a\n'.repeat(1000))).toBe(false)
    expect(isHeavy('a'.repeat(HEAVY_LINE + 1))).toBe(true)
    expect(isHeavy('a\n'.repeat(1_000_000))).toBe(true)
  })
})

describe('the app’s single keys', () => {
  it('leave the editor alone', () => {
    const el = (tagName: string, isContentEditable = false): Element =>
      ({ tagName, isContentEditable }) as unknown as Element
    expect(isTypingIn(el('DIV', true))).toBe(true)
    expect(isTypingIn(el('TEXTAREA'))).toBe(true)
    expect(isTypingIn(el('DIV'))).toBe(false)
  })
})
