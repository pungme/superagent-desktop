import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore, useOverlayLock } from '../state'

type Loaded =
  | { state: 'loading' }
  | { state: 'ready'; url: string; name: string }
  | { state: 'failed'; reason: 'missing' | 'invalid' | 'too-big' }

const WHY: Record<'missing' | 'invalid' | 'too-big', string> = {
  missing: 'This file is no longer there.',
  invalid: 'This file is not a readable PDF.',
  'too-big': 'This PDF is too large to open here.'
}

/**
 * A PDF the chat sent, read in place: a modal over the app with the system's own
 * PDF viewer (page scroll, zoom, search, print) in it. The browser pane is not
 * touched — it keeps whatever page it had. Esc, the × and a click outside close
 * it. Mounted once, at the root; anything that shows a PDF card opens it
 * through the store.
 */
export function PdfModal(): React.JSX.Element | null {
  const open = useStore((s) => s.pdfModal)
  const close = useStore((s) => s.closePdfModal)
  useOverlayLock(!!open)
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const key = open ? `${open.base ?? ''}|${open.path}` : null
  useEffect(() => {
    if (!open) return
    let alive = true
    let url: string | null = null
    void window.cove
      .fileReadPdf(open.path, open.base)
      .then((r) => {
        if (!alive) return
        if (!r.ok) return setLoaded({ state: 'failed', reason: r.reason })
        url = URL.createObjectURL(new Blob([r.data as BlobPart], { type: 'application/pdf' }))
        setLoaded({ state: 'ready', url, name: r.name })
      })
      .catch(() => alive && setLoaded({ state: 'failed', reason: 'missing' }))
    return () => {
      alive = false
      if (url) URL.revokeObjectURL(url)
      setLoaded({ state: 'loading' }) // the next file starts from "Opening…"
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, close])
  if (!open) return null
  const fallback = open.path.split('/').pop() || open.path
  const name = loaded.state === 'ready' ? loaded.name : decodeSafe(fallback)
  return createPortal(
    <div className="pdf-modal" role="dialog" aria-modal="true" aria-label={name} onClick={close}>
      <div className="pdf-modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-head">
          <span className="pdf-modal-name" title={open.path}>
            {name}
          </span>
          <button
            className="pdf-modal-btn"
            onClick={() => void window.cove.filesOpenExternal(open.path)}
            title="Open in the default PDF app"
          >
            Open in app
          </button>
          <button
            className="pdf-modal-close"
            onClick={close}
            aria-label="Close"
            title="Close (Esc)"
          >
            ×
          </button>
        </div>
        <div className="pdf-modal-body">
          {loaded.state === 'ready' ? (
            <iframe className="pdf-modal-frame" src={loaded.url} title={name} />
          ) : loaded.state === 'failed' ? (
            <div className="pdf-modal-note">{WHY[loaded.reason]}</div>
          ) : (
            <div className="pdf-modal-note">Opening…</div>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
