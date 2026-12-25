import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  MAX_NAME,
  blankNames,
  blanksIn,
  promptProblem,
  searchLibrary,
  suggestName,
  type LibraryPrompt
} from '../../../shared/prompt-library'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { useOverlayLock, useStore } from '../state'
import { cmdKey, ctrlKey, keyLabel } from '../lib/platform'
import { holdPaletteFocus } from '../lib/palette-focus'
import { boxText, currentBox } from '../lib/prompt-insert'
import {
  INSERT_RESULT,
  OPEN_LIBRARY,
  insertFromLibrary,
  openPromptLibrary,
  useLibrary,
  type InsertResult,
  type OpenLibrary
} from '../lib/prompt-library'
import { MatchText } from './MatchText'
import { LibraryGlyph } from './PromptLibraryButton'
import './archived.css'
import './prompt-library.css'

interface Toast {
  at: number
  text: string
  act?: { label: string; run: () => void }
}

/** What the host asks of the panel that is open. */
interface PanelHold {
  /** True: words in the form are not saved, so it stays and asks first. */
  hold: (how: OpenLibrary) => boolean
}

const deleted = (gone: LibraryPrompt[]): string =>
  gone.length === 1 ? `Deleted “${gone[0].name}”` : `${gone.length} prompts removed`

/** The prompt library's panel and its toast, once in App: ⌘P, the message box's button, ⌘K. */
export function PromptLibraryHost({
  onOpen,
  onInsert
}: {
  /** Another panel in the way (⌘K) steps aside. */
  onOpen: () => void
  /** A prompt is on its way to the message box: show it (closes Settings). */
  onInsert: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState<(OpenLibrary & { n: number }) | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const say = useCallback((t: Omit<Toast, 'at'>) => setToast({ ...t, at: Date.now() }), [])
  // Every delete since the app started, the last one at the end. Apart from the messages, so nothing
  // said later takes Undo away; the library offers it for as long as there is one to undo.
  const [gone, setGone] = useState<LibraryPrompt[][]>([])
  const [goneAt, setGoneAt] = useState<number | null>(null)
  const panel = useRef<PanelHold | null>(null)
  const cb = useRef({ onOpen, onInsert })
  useEffect(() => {
    cb.current = { onOpen, onInsert }
  })

  useEffect(() => {
    const show = (e: Event): void => {
      cb.current.onOpen()
      const how = (e as CustomEvent<OpenLibrary>).detail ?? {}
      if (panel.current?.hold(how)) return
      setOpen((o) => ({ ...how, n: (o?.n ?? 0) + 1 }))
    }
    // ⌘P again closes it, through the panel, which asks first when a prompt is half written.
    const menu = (): void => {
      if (document.querySelector('.plib-panel'))
        window.dispatchEvent(new CustomEvent('cove:prompt-library-close'))
      else openPromptLibrary()
    }
    const inserting = (): void => cb.current.onInsert()
    const inserted = (e: Event): void => {
      const { prompt, how, chat } = (e as CustomEvent<InsertResult>).detail
      if (how === 'none')
        say({ text: `No chat is open here, so “${prompt.name}” is copied. Paste it in any chat.` })
      else if (how === 'beside')
        say({
          text: `The chat is beside the page again, so you can see “${prompt.name}”.`,
          act: { label: 'Float it', run: () => useStore.getState().setBrowserFirst(true) }
        })
      else if (how === 'busy' || how === 'away')
        say({
          text:
            how === 'busy'
              ? `The message box is busy, so “${prompt.name}” is not in it yet.`
              : `“${prompt.name}” is not in yet: open the chat it was for, then try again.`,
          act: { label: 'Try again', run: () => insertFromLibrary(prompt, chat) }
        })
    }
    window.addEventListener(OPEN_LIBRARY, show)
    window.addEventListener('cove:menu-prompts', menu)
    window.addEventListener('cove:prompt-inserting', inserting)
    window.addEventListener(INSERT_RESULT, inserted)
    return () => {
      window.removeEventListener(OPEN_LIBRARY, show)
      window.removeEventListener('cove:menu-prompts', menu)
      window.removeEventListener('cove:prompt-inserting', inserting)
      window.removeEventListener(INSERT_RESULT, inserted)
    }
  }, [say])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(
      () => setToast((x) => (x?.at === toast.at ? null : x)),
      toast.act ? 8000 : 5000
    )
    return () => clearTimeout(t)
  }, [toast])
  useEffect(() => {
    if (goneAt === null) return
    const t = setTimeout(() => setGoneAt(null), 8000)
    return () => clearTimeout(t)
  }, [goneAt])
  // One that is back some other way (the examples added again) has nothing left to undo.
  useEffect(
    () =>
      window.cove.onPromptLibraryChanged((list) => {
        const here = new Set(list.map((p) => p.id))
        setGone((g) =>
          g.some((ps) => ps.some((p) => here.has(p.id)))
            ? g.map((ps) => ps.filter((p) => !here.has(p.id))).filter((ps) => ps.length)
            : g
        )
      }),
    []
  )

  const onDeleted = useCallback((ps: LibraryPrompt[]) => {
    setGone((g) => [...g, ps])
    setGoneAt(Date.now())
  }, [])
  const last = gone[gone.length - 1]
  const undo = useCallback(() => {
    if (!last) return
    setGone((g) => g.filter((x) => x !== last))
    // The one before it is offered next.
    setGoneAt((at) => (at === null ? null : Date.now()))
    void window.cove.promptLibraryRestore(last)
  }, [last])

  return (
    <>
      {open && (
        <Panel
          key={open.n}
          holdRef={panel}
          how={open}
          onClose={() => setOpen(null)}
          say={say}
          onDeleted={onDeleted}
          undo={last ? undo : null}
        />
      )}
      {(toast || (last && goneAt !== null)) &&
        createPortal(
          <div className="plib-toasts">
            {last && goneAt !== null && (
              <div className="arc-toast plib-toast" role="status" data-testid="prompt-undo">
                <span className="arc-toast-text">{deleted(last)}</span>
                <button onClick={undo}>Undo</button>
              </div>
            )}
            {toast && (
              <div className="arc-toast plib-toast" role="status" data-testid="prompt-toast">
                <span className="arc-toast-text">{toast.text}</span>
                <button
                  onClick={() => {
                    setToast(null)
                    toast.act?.run()
                  }}
                >
                  {toast.act?.label ?? 'OK'}
                </button>
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  )
}

/** What the form is editing. `direct`: opened just to save, so saving closes the panel. */
interface Draft {
  id?: string
  name: string
  text: string
  was: { name: string; text: string }
  direct?: boolean
}

const newDraft = (text = '', name = '', direct = false): Draft => ({
  name: name || (text ? suggestName(text) : ''),
  text,
  was: { name: '', text: '' },
  direct
})

const count = (n: number, one: string): string =>
  `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`

/** The preview draws at most this much; a prompt goes into the box whole. */
const PREVIEW_MAX = 12_000

function Panel({
  holdRef,
  how,
  onClose,
  say,
  onDeleted,
  undo
}: {
  holdRef: RefObject<PanelHold | null>
  how: OpenLibrary
  onClose: () => void
  say: (t: Omit<Toast, 'at'>) => void
  onDeleted: (gone: LibraryPrompt[]) => void
  undo: (() => void) | null
}): React.JSX.Element {
  const list = useLibrary(true)
  const [ready, setReady] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // The selected chat's message box as this opens, and what is in it. A prompt goes to that one.
  const { save } = how
  const [box] = useState(() => how.box ?? currentBox())
  const [typed] = useState(() => boxText(box))
  const [draft, setDraft] = useState<Draft | null>(() =>
    save === undefined ? null : newDraft(save === 'box' ? typed : save, '', true)
  )
  const [discard, setDiscard] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const rows = useRef<HTMLDivElement>(null)

  useOverlayLock(true)
  useEffect(() => {
    void window.cove.promptLibraryList().finally(() => setReady(true))
  }, [])

  const found = useMemo(() => searchLibrary(list, query), [list, query])
  const index = Math.max(
    0,
    found.findIndex((p) => p.id === selectedId)
  )
  const active: LibraryPrompt | undefined = found[index]
  const examples = useMemo(() => list.filter((p) => p.example), [list])
  const typedKept = typed !== '' && list.some((p) => p.text.trim() === typed.trim())
  const dirty = !!draft && (draft.name !== draft.was.name || draft.text !== draft.was.text)

  /** What was asked for while the form had words that are not saved; it comes once they are let go. */
  const wanted = useRef<OpenLibrary | null>(null)
  useEffect(() => {
    holdRef.current = {
      hold: (next) => {
        if (!dirty) return false
        wanted.current = next
        setDiscard(true)
        return true
      }
    }
    return () => void (holdRef.current = null)
  }, [holdRef, dirty])

  const close = useCallback(() => {
    onClose()
    if (box?.isConnected && box.getClientRects().length)
      requestAnimationFrame(() => box.focus({ preventScroll: true }))
  }, [onClose, box])
  const leaveForm = useCallback(() => {
    setDiscard(false)
    const next = wanted.current
    if (next) {
      holdRef.current = null
      openPromptLibrary(next)
    } else if (draft?.direct) close()
    else setDraft(null)
  }, [draft, close, holdRef])
  const keepEditing = (): void => {
    wanted.current = null
    setDiscard(false)
  }
  /** Esc, a click outside, ⌘P: one step back, and never past words that are not saved. */
  const back = (all = false): void => {
    if (draft) {
      if (dirty) {
        wanted.current = null
        setDiscard((d) => !d)
      } else if (all) close()
      else leaveForm()
    } else if (query && !all) setQuery('')
    else close()
  }
  const backRef = useRef(back)
  useEffect(() => {
    backRef.current = back
  })
  useEscapeClose(() => backRef.current())
  useEffect(() => {
    const on = (): void => backRef.current(true)
    window.addEventListener('cove:prompt-library-close', on)
    return () => window.removeEventListener('cove:prompt-library-close', on)
  }, [])

  // The search has the keyboard whenever the list shows, also when a page had it before.
  const editing = !!draft
  useEffect(() => {
    if (editing) return
    return holdPaletteFocus({
      field: () => search.current,
      active: () => document.activeElement,
      inside: (el) => !!el && !!panel.current?.contains(el),
      focusShell: () => window.cove.browserFocusShell(),
      later: (fn, ms) => {
        const id = window.setTimeout(fn, ms)
        return () => window.clearTimeout(id)
      }
    })
  }, [editing])
  const activeId = active?.id
  useEffect(() => {
    rows.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  const insert = (p: LibraryPrompt): void => {
    onClose()
    insertFromLibrary(p, box)
  }
  const enter = (): void => {
    if (active) insert(active)
    else setDraft(newDraft('', query.trim()))
  }
  // Return pressed before the list was here (⌘P, Return in one go): it counts once it is.
  const [early, setEarly] = useState(false)
  const enterRef = useRef(enter)
  useEffect(() => {
    enterRef.current = enter
  })
  useEffect(() => {
    if (ready && early) enterRef.current()
  }, [ready, early])
  const edit = (p: LibraryPrompt): void =>
    setDraft({ id: p.id, name: p.name, text: p.text, was: { name: p.name, text: p.text } })
  const remove = async (gone: LibraryPrompt[]): Promise<void> => {
    if (gone.length === 1) setSelectedId((found[index + 1] ?? found[index - 1])?.id ?? null)
    const back = await window.cove.promptLibraryRemove(gone.map((p) => p.id))
    if (back.length) onDeleted(back)
    search.current?.focus()
  }
  const undoButton = undo && (
    <button type="button" className="cmdk-act plib-undo" onClick={undo}>
      Undo delete{!query && <kbd>{keyLabel('⌘Z')}</kbd>}
    </button>
  )
  const saveTyped = (): void => setDraft(newDraft(typed, '', true))

  return createPortal(
    <div
      className="cmdk-backdrop plib-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) back(true)
      }}
    >
      <div
        ref={panel}
        className="cmdk-panel plib-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Prompt library"
      >
        {draft ? (
          <Form
            draft={draft}
            onChange={(d) => {
              setDraft(d)
              keepEditing()
            }}
            discard={discard}
            onKeepEditing={keepEditing}
            onDiscard={leaveForm}
            onCancel={() => backRef.current()}
            onSaved={(p, existed) => {
              wanted.current = null
              setSelectedId(p.id)
              setQuery('')
              if (existed) {
                say({ text: `Already in your library as “${p.name}”` })
                setDraft(null)
              } else if (draft.direct) {
                say({
                  text: `“${p.name}” is in your prompt library`,
                  act: { label: 'Show', run: () => openPromptLibrary() }
                })
                close()
              } else setDraft(null)
            }}
          />
        ) : (
          <>
            <div className="cmdk-field plib-field">
              <span className="plib-glyph">
                <LibraryGlyph size={16} />
              </span>
              <input
                ref={search}
                autoFocus
                className="cmdk-input"
                placeholder="Search your prompts…"
                aria-label="Search your prompts"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setSelectedId(null)
                }}
                onKeyDown={(e) => {
                  const cmd = cmdKey(e) && !ctrlKey(e) && !e.altKey && !e.shiftKey
                  const key = e.key.toLowerCase()
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    const to = index + (e.key === 'ArrowDown' ? 1 : -1)
                    setSelectedId(found[Math.max(0, Math.min(found.length - 1, to))]?.id ?? null)
                  } else if (e.key === 'Enter') {
                    e.preventDefault()
                    if (ready) enter()
                    else setEarly(true)
                  } else if (cmd && key === 'e' && active) {
                    e.preventDefault()
                    edit(active)
                  } else if (cmd && key === 's' && typed && !typedKept) {
                    e.preventDefault()
                    saveTyped()
                  } else if (cmd && key === 'z' && undo && !query) {
                    e.preventDefault()
                    undo()
                  }
                }}
              />
              <button
                type="button"
                className="plib-new"
                onClick={() => setDraft(newDraft('', found.length ? '' : query.trim()))}
              >
                New prompt
              </button>
            </div>
            {typed && !typedKept && (
              <button type="button" className="plib-keep" onClick={saveTyped}>
                <span className="plib-keep-what">Save what is in the message box</span>
                <span className="plib-keep-text">{typed.slice(0, 200)}</span>
                <kbd>{keyLabel('⌘S')}</kbd>
              </button>
            )}
            {found.length > 0 ? (
              <div className="plib-body">
                <div className="plib-list" ref={rows} role="listbox" aria-label="Prompts">
                  {found.map((p) => (
                    <div
                      key={p.id}
                      role="option"
                      aria-selected={p === active}
                      className={`plib-row${p === active ? ' active' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setSelectedId(p.id)}
                      onDoubleClick={() => insert(p)}
                    >
                      <span className="plib-row-name">
                        <MatchText text={p.name} query={query} />
                      </span>
                      <span className="plib-row-text">{p.text.slice(0, 160)}</span>
                    </div>
                  ))}
                  {!query && examples.length > 0 && (
                    <div className="plib-examples">
                      {count(examples.length, 'example')} to start from.{' '}
                      <button type="button" onClick={() => void remove(examples)}>
                        Remove {examples.length === 1 ? 'it' : 'them'}
                      </button>
                    </div>
                  )}
                </div>
                {active && <Preview p={active} />}
              </div>
            ) : (
              ready && (
                <div className="plib-empty">
                  {query ? (
                    <>
                      <p>No prompt has “{query.trim()}” in it.</p>
                      <div className="plib-empty-acts">
                        <button
                          type="button"
                          className="plib-btn primary"
                          onClick={() => setDraft(newDraft('', query.trim()))}
                        >
                          New prompt “{query.trim().slice(0, 40)}”
                        </button>
                        <button type="button" className="plib-btn" onClick={() => setQuery('')}>
                          Show all
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <h3>Keep the prompts you use again and again</h3>
                      <p>
                        Write one here, or point at a message you sent and press the books beside
                        it. They are here in every project.
                      </p>
                      <div className="plib-empty-acts">
                        <button
                          type="button"
                          className="plib-btn primary"
                          onClick={() => setDraft(newDraft())}
                        >
                          New prompt
                        </button>
                        <button
                          type="button"
                          className="plib-btn"
                          onClick={() => void window.cove.promptLibraryExamples()}
                        >
                          Add the examples
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )
            )}
            {undo && !active && (
              <div className="cmdk-foot">
                <span className="cmdk-foot-what" />
                {undoButton}
              </div>
            )}
            {active && (
              <div className="cmdk-foot">
                <span className="cmdk-foot-what">Goes in the message box, not sent</span>
                <button
                  type="button"
                  className="cmdk-act plib-insert"
                  onClick={() => insert(active)}
                >
                  Insert<kbd>↩</kbd>
                </button>
                <button type="button" className="cmdk-act" onClick={() => edit(active)}>
                  Edit<kbd>{keyLabel('⌘E')}</kbd>
                </button>
                <button type="button" className="cmdk-act" onClick={() => void remove([active])}>
                  Delete
                </button>
                {undoButton}
              </div>
            )}
          </>
        )}
      </div>
    </div>,
    document.body
  )
}

/** The selected prompt, whole, with its blanks marked. */
function Preview({ p }: { p: LibraryPrompt }): React.JSX.Element {
  const parts = useMemo(() => {
    const text = p.text.slice(0, PREVIEW_MAX)
    const out: React.ReactNode[] = []
    let last = 0
    for (const b of blanksIn(text)) {
      out.push(text.slice(last, b.start), <mark key={b.start}>{b.raw}</mark>)
      last = b.end
    }
    out.push(text.slice(last))
    return out
  }, [p.text])
  const blanks = blankNames(p.text).length
  const words = useMemo(() => p.text.split(/\s+/).filter(Boolean).length, [p.text])
  return (
    <div
      className="plib-preview"
      key={p.id}
      tabIndex={0}
      aria-label={`${p.name}, the whole prompt`}
    >
      <h3>{p.name}</h3>
      <div className="plib-meta">
        {count(words, 'word')}
        {blanks > 0 && ` · ${count(blanks, 'blank')} to fill in`}
        {blanks > 1 && ', Tab goes to the next'}
      </div>
      <div className="plib-text">{parts}</div>
      {p.text.length > PREVIEW_MAX && (
        <div className="plib-meta">Only the start is shown here. All of it is inserted.</div>
      )}
    </div>
  )
}

function Form({
  draft,
  onChange,
  discard,
  onKeepEditing,
  onDiscard,
  onCancel,
  onSaved
}: {
  draft: Draft
  onChange: (d: Draft) => void
  discard: boolean
  onKeepEditing: () => void
  onDiscard: () => void
  onCancel: () => void
  onSaved: (p: LibraryPrompt, existed: boolean) => void
}): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const name = useRef<HTMLInputElement>(null)
  const text = useRef<HTMLTextAreaElement>(null)
  // A new prompt starts with its words; one that has them starts with its name, ready to replace.
  useEffect(() => {
    window.cove.browserFocusShell()
    if (text.current?.value) {
      name.current?.focus()
      name.current?.select()
    } else text.current?.focus()
  }, [])
  const blanks = useMemo(() => blankNames(draft.text), [draft.text])

  const save = async (): Promise<void> => {
    const problem = promptProblem(draft)
    if (problem || busy) {
      setError(problem)
      if (problem) text.current?.focus()
      return
    }
    setBusy(true)
    const r = await window.cove
      .promptLibrarySave({ id: draft.id, name: draft.name, text: draft.text })
      .catch(() => ({ ok: false as const, error: 'It could not be saved. Try again.' }))
    setBusy(false)
    if (r.ok) onSaved(r.prompt, !!r.existed)
    else setError(r.error)
  }

  return (
    <form
      className="plib-form"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
      onKeyDown={(e) => {
        if (cmdKey(e) && !ctrlKey(e) && !e.altKey && !e.shiftKey) {
          if (e.key === 'Enter' || e.key.toLowerCase() === 's') {
            e.preventDefault()
            void save()
          }
        }
      }}
    >
      <h2>
        {draft.id ? 'Edit prompt' : draft.direct ? 'Save to your prompt library' : 'New prompt'}
      </h2>
      <label htmlFor="plib-name">Name</label>
      <input
        id="plib-name"
        ref={name}
        maxLength={MAX_NAME}
        placeholder={
          draft.text.trim() ? suggestName(draft.text) : 'Taken from the text if left empty'
        }
        value={draft.name}
        onChange={(e) => onChange({ ...draft, name: e.target.value })}
      />
      <label htmlFor="plib-text">Prompt</label>
      <textarea
        id="plib-text"
        ref={text}
        placeholder="What you want to ask, the way you would type it in a chat"
        value={draft.text}
        onChange={(e) => {
          setError(null)
          onChange({ ...draft, text: e.target.value })
        }}
      />
      <div className={`plib-hint${error ? ' error' : ''}`} role={error ? 'alert' : undefined}>
        {error ??
          (blanks.length
            ? `Blanks to fill in: ${blanks.slice(0, 6).join(', ')}${blanks.length > 6 ? '…' : ''}`
            : 'Something different each time? Write it as [subject] and fill it in after inserting.')}
      </div>
      <div className="plib-form-foot">
        {discard ? (
          <>
            <span className="plib-discard">This is not saved.</span>
            <button type="button" className="plib-btn" onClick={onDiscard}>
              Discard
            </button>
            <button type="button" className="plib-btn primary" autoFocus onClick={onKeepEditing}>
              Keep editing
            </button>
          </>
        ) : (
          <>
            <button type="button" className="plib-btn" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="plib-btn primary" disabled={busy}>
              Save<kbd>{keyLabel('⌘↩')}</kbd>
            </button>
          </>
        )}
      </div>
    </form>
  )
}
