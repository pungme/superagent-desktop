// @vitest-environment jsdom
/**
 * The viewer never loses what you typed, and never writes it anywhere it was not read from.
 * The real component in a simulated page, with a made-up disk; the editor is a stand-in that hands
 * over text as CodeMirror does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { textSettings } from '../lib/code-setup'
import { FileViewer } from './FileViewer'

const editor = vi.hoisted(() => ({
  props: null as null | { value: string; onChange: (s: string) => void; path: string }
}))
vi.mock('./CodeView', () => ({
  default: (props: NonNullable<typeof editor.props>) => {
    editor.props = props
    return null
  }
}))
vi.mock('./Markdown', () => ({ Markdown: () => null }))

const disk = new Map<string, string>()
const writes: [string, string][] = []
let write: (path: string, text: string) => Promise<boolean>
const save = async (path: string, text: string): Promise<boolean> => {
  writes.push([path, text])
  disk.set(path, text)
  return true
}

let root: Root
let host: HTMLDivElement
let shownPath: string | null
let closed = 0

const settle = (ms = 30): Promise<void> =>
  act(() => new Promise<void>((r) => void setTimeout(r, ms)))
/** What the desk does: shows a file, and takes the viewer away when it asks to close. */
async function show(path: string | null): Promise<void> {
  shownPath = path
  await act(async () => {
    root.render(
      path
        ? createElement(FileViewer, {
            path,
            onClose: () => {
              closed++
              shownPath = null
              root.render(createElement('div'))
            }
          })
        : createElement('div')
    )
  })
  await settle()
}
const button = (label: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].find(
    (b) => b.textContent === label || b.title === label
  )
  if (!found) throw new Error(`no button "${label}" in: ${host.textContent}`)
  return found
}
const press = async (label: string): Promise<void> => {
  await act(async () => button(label).click())
  await settle()
}
const type = async (text: string): Promise<void> => {
  await act(async () => editor.props!.onChange(text))
}
const tell = async (event: string): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(new Event(event))
  })
  await settle()
}
/** Open in Edit, type, and have an agent change the same file before it is saved. */
async function conflictOn(path: string): Promise<void> {
  await show(path)
  await press('Edit')
  await type('MY WORDS')
  disk.set(path, 'the agent wrote this')
  await tell('cove:workspace-idle')
  expect(host.textContent).toContain('Changed while you were editing')
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  disk.clear()
  writes.length = 0
  closed = 0
  editor.props = null
  write = save
  Object.assign(window, {
    cove: {
      fileRead: async (p: string) => disk.get(p) ?? null,
      fileWrite: (p: string, t: string) => write(p, t)
    }
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  if (shownPath) await show(null)
  await act(async () => root.unmount())
  host.remove()
})

describe('A1: during "Changed while you were editing"', () => {
  it('the close button does not drop the words', async () => {
    disk.set('/p/a1.ts', 'start')
    await conflictOn('/p/a1.ts')
    await press('Close')
    expect(closed).toBe(0)
    expect(editor.props!.value).toBe('MY WORDS')
  })
  it('switching files and back keeps the words and the choice', async () => {
    disk.set('/p/a1b.ts', 'start')
    disk.set('/p/other.ts', 'other')
    await conflictOn('/p/a1b.ts')
    await show('/p/other.ts')
    await show('/p/a1b.ts')
    expect(editor.props?.value).toBe('MY WORDS')
    expect(host.textContent).toContain('Changed while you were editing')
    expect(disk.get('/p/a1b.ts')).toBe('the agent wrote this')
    await press('Keep Mine')
    await tell('cove:flush-edits')
    expect(disk.get('/p/a1b.ts')).toBe('MY WORDS')
  })
})

describe('A2: a save that fails', () => {
  it('says so, keeps the text and the file open, and does not retry for ever', async () => {
    disk.set('/p/a2.ts', 'start')
    let tries = 0
    write = async () => (tries++, false)
    await show('/p/a2.ts')
    await press('Edit')
    await type('MY WORDS')
    await settle(2200)
    expect(host.textContent).toContain('Could not save')
    expect(host.textContent).not.toContain('Saving…')
    expect(tries).toBe(1)
    await press('Close')
    expect(closed).toBe(0)
    expect(editor.props!.value).toBe('MY WORDS')
    // It works again (room on the disk): Try Again writes it.
    write = save
    await press('Try Again')
    expect(disk.get('/p/a2.ts')).toBe('MY WORDS')
    expect(host.textContent).not.toContain('Could not save')
  })
  it('keeps the words when you switch away', async () => {
    disk.set('/p/a2b.ts', 'start')
    disk.set('/p/other.ts', 'other')
    write = async () => false
    await show('/p/a2b.ts')
    await press('Edit')
    await type('MY WORDS')
    await show('/p/other.ts')
    await show('/p/a2b.ts')
    expect(editor.props?.value).toBe('MY WORDS')
  })
})

describe('C1: words put back are not kept twice', () => {
  it('saved after a failed save: opening the file later writes nothing', async () => {
    disk.set('/p/c1a.ts', 'start')
    disk.set('/p/other.ts', 'other')
    write = async () => false
    await show('/p/c1a.ts')
    await press('Edit')
    await type('DRAFT1')
    await show('/p/other.ts')
    write = save
    await show('/p/c1a.ts')
    await type('DRAFT2')
    await tell('cove:flush-edits')
    expect(disk.get('/p/c1a.ts')).toBe('DRAFT2')
    await press('Close')
    // Put back to what it was, as git checkout does.
    disk.set('/p/c1a.ts', 'start')
    writes.length = 0
    await show('/p/c1a.ts')
    await settle(900)
    expect(writes).toEqual([])
    expect(disk.get('/p/c1a.ts')).toBe('start')
  })
  it('saved after Keep Mine: the old words and the choice do not come back', async () => {
    disk.set('/p/c1b.ts', 'start')
    disk.set('/p/other.ts', 'other')
    await conflictOn('/p/c1b.ts')
    await show('/p/other.ts')
    await show('/p/c1b.ts')
    await press('Keep Mine')
    await type('MY WORDS and more')
    await tell('cove:flush-edits')
    await press('Close')
    await show('/p/c1b.ts')
    await press('Edit')
    expect(editor.props!.value).toBe('MY WORDS and more')
    expect(host.textContent).not.toContain('Changed while you were editing')
    expect(disk.get('/p/c1b.ts')).toBe('MY WORDS and more')
  })
  it('put back, failing again and switching away still keeps them', async () => {
    disk.set('/p/c1c.ts', 'start')
    disk.set('/p/other.ts', 'other')
    write = async () => false
    await show('/p/c1c.ts')
    await press('Edit')
    await type('MY WORDS')
    await show('/p/other.ts')
    await show('/p/c1c.ts')
    await settle(900)
    expect(host.textContent).toContain('Could not save')
    await show('/p/other.ts')
    // Once more, this time gone again before the save had a go.
    await show('/p/c1c.ts')
    await show('/p/other.ts')
    await show('/p/c1c.ts')
    expect(editor.props?.value).toBe('MY WORDS')
    expect(disk.get('/p/c1c.ts')).toBe('start')
  })
})

describe('A4: a file that could not be read', () => {
  it('is never written, least of all with another file’s text', async () => {
    disk.set('/p/a4.ts', 'start')
    await conflictOn('/p/a4.ts')
    await show('/p/unreadable.csv')
    await tell('cove:flush-edits')
    await settle(900)
    expect(writes.filter(([p]) => p === '/p/unreadable.csv')).toEqual([])
  })
})

describe('A5: closing while a save runs', () => {
  it('waits for it, then saves what was typed meanwhile', async () => {
    disk.set('/p/a5.ts', 'start')
    let release = (): void => {}
    write = (p, t) =>
      new Promise((done) => {
        release = () => void save(p, t).then(done)
        write = save
      })
    await show('/p/a5.ts')
    await press('Edit')
    await type('one')
    await tell('cove:flush-edits')
    await type('one two')
    await press('Close')
    await act(async () => release())
    await settle(100)
    expect(disk.get('/p/a5.ts')).toBe('one two')
    expect(closed).toBe(1)
  })
})

describe('A6: pasted line ends', () => {
  const paste = (doc: string, clip: string): EditorState => {
    const view = new EditorView({
      state: EditorState.create({ doc, extensions: textSettings(doc, '  ') }),
      parent: document.body
    })
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.assign(event, { clipboardData: { getData: () => clip, files: [], items: [] } })
    view.contentDOM.dispatchEvent(event)
    const state = view.state
    view.destroy()
    return state
  }
  it('become CRLF in a CRLF file', () => {
    const state = paste('a\r\nb', 'x\ny\n')
    expect(state.sliceDoc()).toBe('x\r\ny\r\na\r\nb')
    expect(state.doc.lines).toBe(4)
  })
  it('become LF in an LF file', () => {
    expect(paste('a\nb', 'x\r\ny\r\n').sliceDoc()).toBe('x\ny\na\nb')
  })
})
