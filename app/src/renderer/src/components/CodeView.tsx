/**
 * The code editor behind the file viewer (CodeMirror 6): one view for reading and for editing.
 * Loaded only when a file is opened. The file's text is data: it is never run or drawn as HTML.
 */
import { useEffect, useRef, useState } from 'react'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap
} from '@codemirror/search'
import { Annotation, Compartment, EditorState, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type DecorationSet,
  type ViewUpdate
} from '@codemirror/view'
import { tagHighlighter, tags as t } from '@lezer/highlight'
import { languageFor } from '../lib/code-language'
import { isHeavy } from '../lib/code-document'
import { outsideChange, textSettings } from '../lib/code-setup'
import './code-view.css'

/** Token → class; the colours are the app's --syn-* (code-view.css), so light and dark follow. */
const colours = tagHighlighter([
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.self, t.bool, t.null], class: 'cv-keyword' },
  { tag: [t.string, t.character, t.regexp, t.attributeValue], class: 'cv-string' },
  {
    tag: [t.number, t.atom, t.literal, t.unit, t.escape, t.meta, t.url, t.link],
    class: 'cv-number'
  },
  { tag: [t.comment, t.quote], class: 'cv-comment' },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName)],
    class: 'cv-function'
  },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.variableName)], class: 'cv-type' },
  { tag: [t.propertyName, t.attributeName, t.special(t.variableName)], class: 'cv-attr' },
  { tag: [t.tagName, t.labelName], class: 'cv-tag' },
  { tag: t.heading, class: 'cv-heading' },
  { tag: t.strong, class: 'cv-strong' },
  { tag: t.emphasis, class: 'cv-em' },
  { tag: t.strikethrough, class: 'cv-strike' },
  { tag: t.monospace, class: 'cv-function' },
  { tag: t.processingInstruction, class: 'cv-mark' }
])

/** Markdown source: a band per table row, so a row that wraps still reads as one row. */
const tableRows = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = this.build(view)
    }
    update(u: ViewUpdate): void {
      if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view)
    }
    build(view: EditorView): DecorationSet {
      const out: { from: number; cls: string }[] = []
      const isRow = (s: string): boolean => /^\s*\|.*\|\s*$/.test(s)
      for (const { from, to } of view.visibleRanges) {
        for (let pos = from; pos <= to;) {
          const line = view.state.doc.lineAt(pos)
          pos = line.to + 1
          if (!isRow(line.text) || /^[\s|:-]+$/.test(line.text)) continue
          let above = 0
          while (
            line.number - above > 1 &&
            isRow(view.state.doc.line(line.number - above - 1).text)
          )
            above++
          out.push({
            from: line.from,
            cls: above === 0 ? 'cv-row-head' : above % 2 ? 'cv-row-odd' : 'cv-row-even'
          })
        }
      }
      return Decoration.set(out.map((r) => Decoration.line({ class: r.cls }).range(r.from)))
    }
  },
  { decorations: (v) => v.decorations }
)

/** Marks a change that came from disk, not from the person. */
const External = Annotation.define<boolean>()

/** Keys the app uses for itself (agents list, next agent, message box). */
const APP_KEYS = new Set(['Mod-[', 'Mod-]', 'Mod-l'])

export interface CodeViewProps {
  path: string
  value: string
  editing: boolean
  wrap: boolean
  onChange: (text: string) => void
  onSave: () => void
  onBlur: () => void
  /** Bumped to open the find bar from outside (⌘F with the keyboard elsewhere). */
  findRequest?: number
}

export default function CodeView({
  path,
  value,
  editing,
  wrap,
  onChange,
  onSave,
  onBlur,
  findRequest
}: CodeViewProps): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const parts = useRef({
    mode: new Compartment(),
    wrap: new Compartment(),
    lang: new Compartment()
  })
  // The text the editor and its owner agree on, so a keystroke is not compared with the whole file.
  const known = useRef(value)
  const language = useRef<Extension>([])
  const latest = useRef({ value, editing, wrap, onChange, onSave, onBlur })
  useEffect(() => {
    latest.current = { value, editing, wrap, onChange, onSave, onBlur }
  })

  const lang = languageFor(path)
  // Decided when the file opens (or the disk changes it), never while typing: switching rebuilds
  // the editor, and would take the undo history with it.
  const [heavy, setHeavy] = useState(() => isHeavy(value))

  const modeExt = (on: boolean): Extension =>
    on
      ? [closeBrackets(), indentOnInput(), highlightActiveLine(), highlightActiveLineGutter()]
      : [EditorState.readOnly.of(true), EditorView.editorAttributes.of({ class: 'cv-reading' })]

  const newState = (text: string): EditorState => {
    const save = (): boolean => {
      latest.current.onSave()
      return true
    }
    return EditorState.create({
      doc: text,
      extensions: [
        textSettings(text, lang.indent),
        lineNumbers(),
        history(),
        search({ top: true }),
        syntaxHighlighting(colours),
        heavy ? [] : [bracketMatching(), highlightSelectionMatches()],
        lang.label === 'Markdown' && !heavy ? tableRows : [],
        parts.current.lang.of(language.current),
        parts.current.mode.of(modeExt(latest.current.editing)),
        parts.current.wrap.of(latest.current.wrap ? EditorView.lineWrapping : []),
        keymap.of([
          { key: 'Mod-s', run: save, preventDefault: true },
          { key: 'Ctrl-s', run: save, preventDefault: true },
          ...closeBracketsKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...defaultKeymap.filter((k) => !APP_KEYS.has(k.key ?? '')),
          indentWithTab
        ]),
        EditorView.contentAttributes.of({
          spellcheck: lang.prose ? 'true' : 'false',
          autocorrect: 'off',
          autocapitalize: 'off',
          'aria-label': 'File contents'
        }),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged || u.transactions.every((tr) => tr.annotation(External))) return
          known.current = u.state.sliceDoc()
          latest.current.onChange(known.current)
        }),
        EditorView.domEventHandlers({
          blur: () => {
            latest.current.onBlur()
            return false
          }
        })
      ]
    })
  }

  useEffect(() => {
    const v = new EditorView({ state: newState(latest.current.value), parent: host.current! })
    view.current = v
    known.current = latest.current.value
    let alive = true
    if (!heavy && lang.load) {
      void lang.load().then(
        (ext) => {
          if (!alive) return
          language.current = ext
          v.dispatch({ effects: parts.current.lang.reconfigure(ext) })
          host.current?.setAttribute('data-language', lang.label)
        },
        () => {
          /* plain text */
        }
      )
    }
    return () => {
      alive = false
      view.current = null
      v.destroy()
    }
    // A new file is a new editor (the owner keys it by path).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, heavy])

  useEffect(() => {
    const v = view.current
    if (!v || value === known.current) return
    known.current = value
    if (isHeavy(value) !== heavy) return setHeavy(!heavy)
    const change = outsideChange(v.state, value)
    if (!change) v.setState(newState(value))
    else
      v.dispatch({
        ...change,
        annotations: [change.annotations as never, External.of(true)]
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  useEffect(() => {
    const v = view.current
    if (!v) return
    v.dispatch({ effects: parts.current.mode.reconfigure(modeExt(editing)) })
    if (editing) v.focus()
  }, [editing])

  useEffect(() => {
    view.current?.dispatch({
      effects: parts.current.wrap.reconfigure(wrap ? EditorView.lineWrapping : [])
    })
  }, [wrap])

  useEffect(() => {
    if (findRequest && view.current) openSearchPanel(view.current)
  }, [findRequest])

  return <div ref={host} className={`code-view ${lang.prose ? 'code-view-prose' : ''}`} />
}
