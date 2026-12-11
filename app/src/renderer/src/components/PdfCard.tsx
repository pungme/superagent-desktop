import { useEffect, useState } from 'react'
import { humanSize } from './pdf-target'
import { useStore } from '../state'

type Info =
  | { state: 'loading' }
  | { state: 'missing' }
  | {
      state: 'ok' | 'invalid' | 'locked' | 'too-big'
      abs: string
      size: number
      pages?: number
      thumb?: string
    }

/**
 * A PDF in a reply, as a card: the first page, its name, how many pages and how
 * big. Click opens it in the in-app PDF viewer (a modal over the app); the browser
 * pane is left alone. A file that is not there, or
 * not a PDF, says so on the card instead of failing on click.
 */
export function PdfCard({
  src,
  label,
  baseDir,
  onOpen
}: {
  src: string
  label?: string
  baseDir?: string
  /** Override what a click does; by default the PDF opens in the modal viewer. */
  onOpen?: (absPath: string) => void
}): React.JSX.Element {
  const openPdfModal = useStore((s) => s.openPdfModal)
  const open = onOpen ?? ((abs: string) => openPdfModal(abs))
  const [info, setInfo] = useState<Info>({ state: 'loading' })
  useEffect(() => {
    let alive = true
    const path = src.replace(/[?#].*$/, '')
    void window.cove
      .filePdfInfo(path, baseDir)
      .then((r) => {
        if (alive) setInfo('missing' in r ? { state: 'missing' } : r)
      })
      .catch(() => {
        if (alive) setInfo({ state: 'missing' })
      })
    return () => {
      alive = false
    }
  }, [src, baseDir])

  const name = decodeSafe(
    src
      .replace(/[?#].*$/, '')
      .split('/')
      .pop() || src
  )
  const title = label && label !== src ? label : name
  const ready = info.state !== 'loading' && info.state !== 'missing' && info.state !== 'invalid'
  let sub: string
  if (info.state === 'loading') sub = 'Reading…'
  else if (info.state === 'missing') sub = 'File not found'
  else if (info.state === 'invalid') sub = 'Not a readable PDF'
  else {
    const parts: string[] = []
    if (info.pages) parts.push(`${info.pages} ${info.pages === 1 ? 'page' : 'pages'}`)
    parts.push(humanSize(info.size))
    if (info.state === 'locked') parts.push('password protected')
    sub = parts.join(' · ')
  }
  const thumb = 'thumb' in info && info.thumb ? `data:image/jpeg;base64,${info.thumb}` : null
  return (
    <button
      className={`md-pdf${ready ? '' : ' is-unavailable'}`}
      disabled={!ready}
      onClick={() => info.state !== 'loading' && 'abs' in info && open(info.abs)}
      title={'abs' in info ? info.abs : src}
      aria-label={`PDF ${title}. ${sub}`}
    >
      <span className="md-pdf-thumb">
        {thumb ? <img src={thumb} alt="" /> : <span className="md-pdf-glyph">PDF</span>}
      </span>
      <span className="md-pdf-text">
        <span className="md-pdf-name">{title}</span>
        <span className="md-pdf-sub">{sub}</span>
      </span>
      {ready && <span className="md-pdf-open">Open</span>}
    </button>
  )
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
