import type { FileKind } from '../lib/file-tree'

/**
 * The Files panel's icons: the app's 16px line drawings (the toolbar's Files folder is the closed
 * folder here), one page outline for documents with a small mark inside saying which kind.
 */
function Glyph({
  className,
  children
}: {
  className: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export function ChevronGlyph(): React.JSX.Element {
  return (
    <Glyph className="ft-chevron">
      <path d="M6.2 4.5 9.8 8l-3.6 3.5" />
    </Glyph>
  )
}

export function RefreshGlyph(): React.JSX.Element {
  return (
    <Glyph className="ft-refresh-ic">
      <path d="M12.9 6.4A5.2 5.2 0 1 0 13.2 8" />
      <path d="M13.2 3.2v3.3H9.9" />
    </Glyph>
  )
}

export function FolderGlyph({ open }: { open: boolean }): React.JSX.Element {
  return (
    <Glyph className="ft-icon ft-folder">
      {open ? (
        <>
          <path d="M1.8 12V4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5h4.8c.7 0 1.2.5 1.2 1.2v1" />
          <path
            className="ft-fill"
            d="M1.9 12.4 3.5 7.6c.2-.5.6-.9 1.2-.9h8.7c.7 0 1.1 0.6 0.9 1.2l-1.4 4.3c-.2.6-.6 1.1-1.3 1.1H3c-.8 0-1.3-.2-1.1-.9z"
          />
        </>
      ) : (
        <path
          className="ft-fill"
          d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5H13c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z"
        />
      )}
    </Glyph>
  )
}

const PAGE = (
  <>
    <path d="M4.2 1.8h5L13 5.5V13a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 13V3a1.2 1.2 0 0 1 1.2-1.2z" />
    <path d="M9 2v3.7h3.8" />
  </>
)

const MARKS: Record<FileKind, React.JSX.Element> = {
  code: (
    <>
      {PAGE}
      <path d="M6.6 8.4 5.2 10l1.4 1.6M9.4 8.4l1.4 1.6-1.4 1.6" />
    </>
  ),
  text: (
    <>
      {PAGE}
      <path d="M5.4 8.2h5.2M5.4 10.2h5.2M5.4 12.2h3" />
    </>
  ),
  image: (
    <>
      <rect x="2" y="2.8" width="12" height="10.4" rx="1.8" />
      <circle cx="5.6" cy="6.2" r="1.1" />
      <path d="m2.6 12 3.7-3.5 2.3 2.1 2-1.9 3 2.8" />
    </>
  ),
  pdf: (
    <>
      {PAGE}
      <rect x="5" y="8.8" width="6" height="3" rx="0.6" fill="currentColor" />
    </>
  ),
  data: (
    <>
      {PAGE}
      <path d="M5.3 8.2h5.4v4H5.3zM5.3 10.2h5.4M8 8.2v4" />
    </>
  ),
  media: (
    <>
      {PAGE}
      <path d="m6.4 8 4 2.3-4 2.3z" fill="currentColor" />
    </>
  ),
  archive: (
    <>
      <rect x="1.8" y="2.6" width="12.4" height="3.2" rx="0.8" />
      <path d="M3 5.8v6.4a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V5.8M6.4 8.6h3.2" />
    </>
  ),
  other: PAGE
}

export function FileGlyph({ kind }: { kind: FileKind }): React.JSX.Element {
  return <Glyph className={`ft-icon ft-${kind}`}>{MARKS[kind]}</Glyph>
}
