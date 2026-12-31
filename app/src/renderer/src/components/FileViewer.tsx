import { cmdKey } from '../lib/platform'
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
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
 * In-app viewer/editor for a text file. Markdown renders formatted (View); any
 * text file can be edited in place (Edit → Save). Sits in the content pane where
 * the browser preview would go — so binary previews (PDF/images) still use the
 * native pane, but text no longer shows as Chromium's raw text/plain.
 */
export function FileViewer({ path, cwd, onClose, embedded }: FileViewerProps): React.JSX.Element {
  // Where the file sits inside the project — the folders above it, so the header
  // shows more than a bare name (a folder full of similarly-named files is common).
  const rel = cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path
  const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
  // null = still loading; false = unreadable (too large / binary → offer the OS).
  const [content, setContent] = useState<string | null | false>(null)
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const md = isMarkdown(path)
  // Markdown edits as the formatted page; Source is the plain text, for when you want the marks.
  const [source, setSource] = useState(false)
  const [saving, setSaving] = useState(false)
  // The last saved text, so we know whether the draft has unsaved changes.
  const savedRef = useRef('')
  /**
   * The file changed on disk while you had unsaved edits in it: what it says
   * now. You choose: take that version, or keep yours (Save then writes yours).
   */
  const [conflict, setConflict] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setContent(null)
    setEditing(false)
    setConflict(null)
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
      setContent(text)
      setDraft(text)
      savedRef.current = text
    })
    return () => {
      alive = false
    }
  }, [path])

  // The draft as of now, for the listeners below (they outlive a render).
  const draftRef = useRef(draft)
  useEffect(() => {
    draftRef.current = draft
  }, [draft])

  // Re-read the file when an agent finishes a turn (and when you come back to
  // the window), so a file the agent just edited shows its new text, in View
  // and in Edit alike. Unsaved edits of yours are never replaced: then the
  // viewer says the file changed and lets you choose.
  useEffect(() => {
    let alive = true
    const check = (): void => {
      window.cove.fileRead?.(path)?.then((text) => {
        if (!alive || typeof text !== 'string' || text === savedRef.current) return
        if (draftRef.current === savedRef.current) {
          // Nothing of yours to lose: show the new text.
          setContent(text)
          setDraft(text)
          savedRef.current = text
          setConflict(null)
        } else if (text !== draftRef.current) setConflict(text)
        else {
          // It now says exactly what you typed: nothing left unsaved.
          savedRef.current = text
          setContent(text)
          setConflict(null)
        }
      })
    }
    window.addEventListener('cove:workspace-idle', check)
    window.addEventListener('focus', check)
    return () => {
      alive = false
      window.removeEventListener('cove:workspace-idle', check)
      window.removeEventListener('focus', check)
    }
  }, [path])

  const dirty = draft !== savedRef.current

  const takeTheirs = (): void => {
    if (conflict === null) return
    setContent(conflict)
    setDraft(conflict)
    savedRef.current = conflict
    setConflict(null)
  }
  const keepMine = (): void => {
    if (conflict === null) return
    // Yours is measured against what the file says now, so Save writes it over that.
    savedRef.current = conflict
    setContent(conflict)
    setConflict(null)
  }

  /**
   * Write what you typed to disk. It runs by itself (below), so the file the
   * agent reads is always what you see; ⌘S just does it now. Never over a
   * change someone else (an agent) made since: that shows the choice instead.
   */
  const savingRef = useRef(false)
  const conflictRef = useRef<string | null>(null)
  useEffect(() => {
    conflictRef.current = conflict
  }, [conflict])
  const save = async (): Promise<void> => {
    if (savingRef.current || conflictRef.current !== null) return
    const text = draftRef.current
    if (text === savedRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      const onDisk = await window.cove.fileRead?.(path)
      if (typeof onDisk === 'string' && onDisk !== savedRef.current && onDisk !== text) {
        setConflict(onDisk)
        return
      }
      const ok = await window.cove.fileWrite?.(path, text)
      if (ok) {
        savedRef.current = text
        setContent(text)
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  const saveRef = useRef(save)
  useEffect(() => {
    saveRef.current = save
  })

  // Autosave: shortly after you stop typing, and at once whenever you leave
  // the editor, switch to View, close it, or send the agent a message.
  useEffect(() => {
    if (!dirty || conflict !== null) return
    const t = setTimeout(() => void saveRef.current(), 600)
    return () => clearTimeout(t)
  }, [draft, dirty, conflict, saving])
  useEffect(() => {
    const flush = (): void => void saveRef.current()
    window.addEventListener('cove:flush-edits', flush)
    window.addEventListener('blur', flush)
    return () => {
      window.removeEventListener('cove:flush-edits', flush)
      window.removeEventListener('blur', flush)
      // Closed with something unsaved (the window around it went away): still write it.
      void saveRef.current()
    }
  }, [path])
  const close = (): void => {
    void save().finally(onClose)
  }
  // Escape saves and closes; not while the choice above is open.
  useEscapeClose(close, conflict === null)

  const language = languageFor(path)
  const prose = !!language.prose
  // Too big (or one enormous line) to colour and wrap without stalling the window.
  const heavy = useMemo(() => typeof content === 'string' && isHeavy(content), [content])
  const [wrapChoice, setWrapChoice] = useState<boolean | null>(null)
  useEffect(() => setWrapChoice(null), [path])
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
    <div className="file-viewer" ref={root} onKeyDown={onKeyDown}>
      <div className="file-viewer-bar">
        {!embedded && (
          <span className="file-viewer-title" title={path}>
            <span className="file-viewer-name">{basename(path)}</span>
            {relDir && <span className="file-viewer-path">{relDir}</span>}
          </span>
        )}
        {conflict !== null && <span className="file-viewer-dot" title="Not saved" />}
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
          <span className="file-viewer-conflict-text">Changed while you were editing.</span>
          <span className="file-viewer-spacer" />
          <button onClick={takeTheirs}>Use New Version</button>
          <button className="primary" onClick={keepMine}>
            Keep Mine
          </button>
        </div>
      )}
      <div className="file-viewer-body">
        {content === null && <div className="file-viewer-msg">Loading…</div>}
        {content === false && (
          <div className="file-viewer-msg">
            <p>This file can’t be shown here (too large or not text).</p>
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
              {conflict !== null ? 'Not saved' : saving || dirty ? 'Saving…' : 'Saved'}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

const countWords = (s: string): number => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length
