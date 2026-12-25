import { memo, useEffect, type RefObject } from 'react'
import { LIBRARY_KEYS, openPromptLibrary } from '../lib/prompt-library'
import { registerBox } from '../lib/prompt-insert'
import { isMac } from '../lib/platform'
import './prompt-library.css'

/** In the message box, beside Attach: the prompt library (⌘P). */
export const PromptLibraryButton = memo(function PromptLibraryButton({
  box,
  text
}: {
  box: RefObject<HTMLTextAreaElement | null>
  /** What is typed, with @mentions as whole paths. The same function every render. */
  text: () => string
}): React.JSX.Element {
  useEffect(() => {
    if (box.current) registerBox(box.current, text)
  }, [box, text])
  return (
    <button
      type="button"
      className="easy-prompts"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => openPromptLibrary({ box: box.current ?? undefined })}
      data-keytip="Prompt library"
      data-keytip-keys={LIBRARY_KEYS}
      data-keytip-hint="Prompts you use again and again"
      aria-label="Prompt library"
      aria-keyshortcuts={isMac ? 'Meta+P' : 'Control+Shift+P'}
    >
      <LibraryGlyph />
    </button>
  )
})

/** Books on a shelf: kept, unlike the bookmark of Save for later. */
export function LibraryGlyph({ size = 15 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 2.75h2.75v10.5H2.5zM5.25 4.5H8v8.75H5.25zM9.2 4.35l2.6-.75 2.35 8.95-2.6.7z" />
    </svg>
  )
}
