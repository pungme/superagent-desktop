import { cmdKey } from '../lib/platform'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { languageFor } from '../lib/code-language'
import { isHeavy } from '../lib/code-document'
import { Markdown } from './Markdown'

// The Markdown editor (Milkdown, ProseMirror) is a big library, only needed when you edit.
const MarkdownWysiwyg = lazy(() =>
  import('./MarkdownWysiwyg').then((m) => ({ default: m.MarkdownWysiwyg }))
)

// The code editor (CodeMirror), likewise only when a file is open.
const CodeView = lazy(() => import('./CodeView'))

/** ⌘F from the menu bar, or with the keyboard in the file list (lib/app-shortcuts.ts). */
const FIND_IN_FILE = 'cove:find-in-file'

/** Wrapping is remembered apart for code (off) and for prose (on). */
const wrapKey = (prose: boolean): string => (prose ? 'cove.proseWrap' : 'cove.codeWrap')
const storedWrap = (prose: boolean): boolean => {
  const v = localStorage.getItem(wrapKey(prose))
  return v === null ? prose : v === '1'
}

interface FileViewerProps {
  path: string
  /** The project root, so the header can show where the file sits (relative path). */
  cwd?: string
  onClose: () => void
  /**
   * Inside a desktop window the frame already carries the filename and a close
   * button, so the viewer drops its own rather than showing each of them twice.
   */
  embedded?: boolean
}

const basename = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
const extOf = (p: string): string => p.slice(p.lastIndexOf('.') + 1).toLowerCase()
const isMarkdown = (p: string): boolean => extOf(p) === 'md' || extOf(p) === 'markdown'

/**
 * Words typed and not yet on disk, by file, for as long as the window lives: the viewer goes away
 * whenever another file is opened, also while a save cannot happen (the file changed under you, or
 * the write failed). `base` is what the file said when those words were typed over it.
 */
const unsaved = new Map<string, { draft: string; base: string }>()

/**
 * In-app viewer/editor for a text file. Markdown renders formatted (View); any
 * text file can be edited in place (Edit → Save). Sits in the content pane where
 * the browser preview would go — so binary previews (PDF/images) still use the
 * native pane, but text no longer shows as Chromium's raw text/plain.
 */
export function FileViewer(props: FileViewerProps): React.JSX.Element {
  const [first] = useState(props.path)
  // One document per path: a draft, its save and its choice never reach another file.
  return <FileDocument key={props.path} {...props} switched={props.path !== first} />
}

function FileDocument({
  path,
  cwd,
  onClose,
  embedded,
  switched
}: FileViewerProps & { switched: boolean }): React.JSX.Element {
  // Where the file sits inside the project — the folders above it, so the header
  // shows more than a bare name (a folder full of similarly-named files is common).
  const rel = cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path
  const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
  // null = still loading; false = unreadable (too large / not text → offer the OS).
  const [content, setContent] = useState<string | null | false>(null)
  const [draft, setDraftState] = useState('')
  const [editing, setEditing] = useState(false)
  const md = isMarkdown(path)
  // Markdown edits as the formatted page; Source is the plain text, for when you want the marks.
  const [source, setSource] = useState(false)
  const [saving, setSaving] = useState(false)
  // Nothing is ever written to a file that was not read.
  const loadedRef = useRef(false)
  // The draft as of this instant, and the last saved text (so we know what is unsaved).
  const draftRef = useRef('')
  const savedRef = useRef('')
  const setDraft = useCallback((text: string): void => {
    draftRef.current = text
    setDraftState(text)
  }, [])
  /**
   * The file changed on disk while you had unsaved edits in it: what it says
   * now. You choose: take that version, or keep yours (Save then writes yours).
   */
  const [conflict, setConflictState] = useState<string | null>(null)
  const conflictRef = useRef<string | null>(null)
  const setConflict = useCallback((text: string | null): void => {
    conflictRef.current = text
    setConflictState(text)
  }, [])
  // The text a write failed on; not tried again by itself until it changes.
  const [failed, setFailed] = useState<string | null>(null)
  // Close was pressed while the choice was open.
  const [held, setHeld] = useState(false)
  const running = useRef<Promise<boolean> | null>(null)

  /** The file says `text` and so do we. */
  const settled = (text: string): void => {
    savedRef.current = text
    setContent(text)
    setFailed(null)
    setHeld(false)
    if (unsaved.get(path)?.draft === text) unsaved.delete(path)
  }

  useEffect(() => {
    let alive = true
    // Optional-chained so a stale preload (mid hot-reload) can't crash the app.
    const read = window.cove.fileRead?.(path)
    if (!read) {
      setContent(false)
      return () => {
        alive = false
      }
    }
    read.then((text) => {
      if (!alive) return
      if (text === null) {
        setContent(false)
        return
      }
      loadedRef.current = true
      const kept = unsaved.get(path)
      // This document has them from here on; leaving with them still unsaved keeps them again.
      unsaved.delete(path)
      if (!kept || kept.draft === text) {
        setContent(text)
        setDraft(text)
        savedRef.current = text
        return
      }
      // Your words from last time, as text you can see; the file's own change is a choice.
      savedRef.current = kept.base
      setContent(kept.base)
      setDraft(kept.draft)
      setSource(true)
      setEditing(true)
      if (text !== kept.base) setConflict(text)
    })
    return () => {
      alive = false
    }
  }, [path, setDraft, setConflict])

  // Re-read the file when an agent finishes a turn (and when you come back to
  // the window), so a file the agent just edited shows its new text, in View
  // and in Edit alike. Unsaved edits of yours are never replaced: then the
  // viewer says the file changed and lets you choose.
  const check = (): void => {
    window.cove.fileRead?.(path)?.then((text) => {
      // Not while a save runs: what it is writing would look like someone else's change.
      if (!loadedRef.current || running.current) return
      if (typeof text !== 'string' || text === savedRef.current) return
      if (draftRef.current === savedRef.current) {
        // Nothing of yours to lose: show the new text.
        setDraft(text)
        settled(text)
        setConflict(null)
      } else if (text !== draftRef.current) setConflict(text)
      else {
        // It now says exactly what you typed: nothing left unsaved.
        settled(text)
        setConflict(null)
      }
    })
  }
  const checkRef = useRef(check)
  useEffect(() => {
    checkRef.current = check
  })
  useEffect(() => {
    const again = (): void => checkRef.current()
    window.addEventListener('cove:workspace-idle', again)
    window.addEventListener('focus', again)
    return () => {
      window.removeEventListener('cove:workspace-idle', again)
      window.removeEventListener('focus', again)
    }
  }, [])

  const dirty = draft !== savedRef.current
  const couldNotSave = failed !== null && dirty && conflict === null

  const takeTheirs = (): void => {
    if (conflict === null) return
    unsaved.delete(path)
    setDraft(conflict)
    settled(conflict)
    setConflict(null)
  }
  const keepMine = (): void => {
    if (conflict === null) return
    // Yours is measured against what the file says now, so Save writes it over that.
    savedRef.current = conflict
    setContent(conflict)
    setConflict(null)
    setHeld(false)
  }
  const discard = (): void => {
    unsaved.delete(path)
    setDraft(savedRef.current)
    setFailed(null)
  }

  const writeOut = async (text: string): Promise<boolean> => {
    try {
      const onDisk = await window.cove.fileRead?.(path)
      // Gone, or no longer readable as text: writing over it is not ours to decide.
      if (typeof onDisk === 'string') {
        if (onDisk !== savedRef.current && onDisk !== text) {
          setConflict(onDisk)
          return false
        }
        if (await window.cove.fileWrite?.(path, text)) {
          settled(text)
          return true
        }
      }
    } catch {
      /* said below */
    }
    setFailed(text)
    return false
  }
  /**
   * Write what you typed to disk. It runs by itself (below), so the file the
   * agent reads is always what you see; ⌘S just does it now. Never over a
   * change someone else (an agent) made since: that shows the choice instead.
   * False = your words are not on disk.
   */
  const save = (): Promise<boolean> => {
    // After the one that is running, whatever was typed meanwhile.
    if (running.current) return running.current.then(() => saveRef.current())
    if (!loadedRef.current || draftRef.current === savedRef.current) return Promise.resolve(true)
    if (conflictRef.current !== null) return Promise.resolve(false)
    setSaving(true)
    running.current = writeOut(draftRef.current).finally(() => {
      running.current = null
      setSaving(false)
    })
    return running.current
  }
  const saveRef = useRef(save)
  useEffect(() => {
    saveRef.current = save
  })

  // Autosave: shortly after you stop typing, and at once whenever you leave
  // the editor, switch to View, close it, or send the agent a message.
  useEffect(() => {
    if (!dirty || conflict !== null || failed === draft) return
    const t = setTimeout(() => void saveRef.current(), 600)
    return () => clearTimeout(t)
  }, [draft, dirty, conflict, saving, failed])
  useEffect(() => {
    const flush = (): void => void saveRef.current()
    window.addEventListener('cove:flush-edits', flush)
    window.addEventListener('blur', flush)
    return () => {
      window.removeEventListener('cove:flush-edits', flush)
      window.removeEventListener('blur', flush)
      // Taken away with something unsaved (another file, the window around it): keep the words
      // until they are on disk, and write them now if nothing stands in the way.
      if (!loadedRef.current || draftRef.current === savedRef.current) return
      unsaved.set(path, { draft: draftRef.current, base: savedRef.current })
      void saveRef.current()
    }
  }, [path])
  // Closes only once everything typed is on disk; otherwise the bar above the text says why.
  const close = (): void => {
    void (async () => {
      while (await saveRef.current()) {
        if (!loadedRef.current || draftRef.current === savedRef.current) return onClose()
      }
      setHeld(true)
    })()
  }
  // Escape saves and closes; not while the choice above is open.
  useEscapeClose(close, conflict === null)

  const language = languageFor(path)
  const prose = !!language.prose
  // Too big (or one enormous line) to colour and wrap without stalling the window.
  const heavy = useMemo(() => typeof content === 'string' && isHeavy(content), [content])
  const [wrapChoice, setWrapChoice] = useState<boolean | null>(null)
  const wrap = !heavy && (wrapChoice ?? storedWrap(prose))
  const toggleWrap = (): void => {
    localStorage.setItem(wrapKey(prose), wrap ? '0' : '1')
    setWrapChoice(!wrap)
  }
  // Rendered Markdown and the page editor are not the code editor.
  const code = typeof content === 'string' && !(md && !(editing && source))

  const [findRequest, setFindRequest] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!code) return
    const onFind = (e: Event): void => {
      // Hidden viewers (another project's desk) leave it alone.
      if (e.defaultPrevented || !root.current?.offsetParent) return
      e.preventDefault()
      setFindRequest((n) => n + 1)
    }
    window.addEventListener(FIND_IN_FILE, onFind)
    return () => window.removeEventListener(FIND_IN_FILE, onFind)
  }, [code])
  // ⌘F while the keyboard is on the viewer's own bar (the editor handles its own).
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!code || e.defaultPrevented || !cmdKey(e) || e.altKey || e.shiftKey) return
    if (e.key.toLowerCase() !== 'f') return
    e.preventDefault()
    setFindRequest((n) => n + 1)
  }
  const lines = useMemo(() => (editing ? draft.split('\n').length : 0), [draft, editing])
  const words = useMemo(
    () => (editing && prose && !heavy ? countWords(draft) : null),
    [draft, editing, prose, heavy]
  )

  return (
    <div className={`file-viewer ${switched ? 'switched' : ''}`} ref={root} onKeyDown={onKeyDown}>
      <div className="file-viewer-bar">
        {!embedded && (
          <span className="file-viewer-title" title={path}>
            <span className="file-viewer-name">{basename(path)}</span>
            {relDir && <span className="file-viewer-path">{relDir}</span>}
          </span>
        )}
        {(conflict !== null || couldNotSave) && (
          <span className="file-viewer-dot" title="Not saved" />
        )}
        <div className="file-viewer-spacer" />
        {code && !heavy && (
          <button
            className={`file-viewer-wrap ${wrap ? 'on' : ''}`}
            aria-pressed={wrap}
            title={wrap ? 'Long lines wrap' : 'Long lines scroll sideways'}
            onClick={toggleWrap}
          >
            Wrap
          </button>
        )}
        {content !== false && (
          <div className="file-viewer-tabs">
            <button
              className={`file-viewer-tab ${!editing ? 'on' : ''}`}
              onClick={() => {
                void save()
                setEditing(false)
              }}
            >
              View
            </button>
            <button
              className={`file-viewer-tab ${editing && !(md && source) ? 'on' : ''}`}
              onClick={() => {
                void save()
                setSource(false)
                setEditing(true)
              }}
            >
              Edit
            </button>
            {md && (
              <button
                className={`file-viewer-tab ${editing && source ? 'on' : ''}`}
                onClick={() => {
                  void save()
                  setSource(true)
                  setEditing(true)
                }}
              >
                Source
              </button>
            )}
          </div>
        )}
        {!embedded && (
          <button className="file-viewer-close" onClick={close} title="Close">
            ✕
          </button>
        )}
      </div>
      {conflict !== null && (
        <div className="file-viewer-conflict" role="alert">
          <span className="file-viewer-conflict-text">
            Changed while you were editing.{held && ' Choose one to close.'}
          </span>
          <span className="file-viewer-spacer" />
          <button onClick={takeTheirs}>Use New Version</button>
          <button className="primary" onClick={keepMine}>
            Keep Mine
          </button>
        </div>
      )}
      {couldNotSave && (
        <div className="file-viewer-conflict" role="alert">
          <span className="file-viewer-conflict-text">
            Could not save. Your text is still here.
          </span>
          <span className="file-viewer-spacer" />
          <button onClick={discard}>Discard Changes</button>
          <button className="primary" onClick={() => void save()}>
            Try Again
          </button>
        </div>
      )}
      <div className="file-viewer-body">
        {content === null && <div className="file-viewer-msg">Loading…</div>}
        {content === false && (
          <div className="file-viewer-msg">
            <p>This file can’t be shown here (too large, or not UTF-8 text).</p>
            <button onClick={() => window.cove.filesOpenExternal(path)}>Open in default app</button>
          </div>
        )}
        {content !== null &&
          content !== false &&
          (editing && md && !source ? (
            <div className="file-viewer-md">
              <Suspense fallback={null}>
                <MarkdownWysiwyg
                  value={draft}
                  onChange={setDraft}
                  onSave={() => void save()}
                  onBlur={() => void save()}
                />
              </Suspense>
            </div>
          ) : md && !editing ? (
            <div className="file-viewer-md">
              <Markdown text={content} />
            </div>
          ) : (
            <Suspense fallback={null}>
              <CodeView
                key={path}
                path={path}
                value={draft}
                editing={editing}
                wrap={wrap}
                onChange={setDraft}
                onSave={() => void save()}
                onBlur={() => void save()}
                findRequest={findRequest}
              />
            </Suspense>
          ))}
      </div>
      {typeof content === 'string' && (editing || (code && heavy)) && (
        <div className="file-viewer-foot">
          <span>{language.label}</span>
          {heavy && <span>Large file: plain text</span>}
          <span className="file-viewer-foot-spacer" />
          {words !== null && <span>{words.toLocaleString()} words</span>}
          {editing && <span>{lines.toLocaleString()} lines</span>}
          {editing && (
            <span className={dirty ? 'file-viewer-foot-edited' : ''}>
              {conflict !== null
                ? 'Not saved'
                : couldNotSave
                  ? 'Could not save'
                  : saving || dirty
                    ? 'Saving…'
                    : 'Saved'}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

const countWords = (s: string): number => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length
