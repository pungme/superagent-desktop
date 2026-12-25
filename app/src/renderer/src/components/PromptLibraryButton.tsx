import { useEffect, useRef, type RefObject } from 'react'
import { openPromptLibrary } from '../lib/prompt-library'
import { registerBox, setBox } from '../lib/prompt-insert'
import './prompt-library.css'

/** In the message box, beside Attach: the prompt library (⌘P). */
export function PromptLibraryButton({
  box,
  text
}: {
  box: RefObject<HTMLTextAreaElement | null>
  /** What is typed, with @mentions as whole paths. */
  text: () => string
}): React.JSX.Element {
  const now = useRef(text)
  useEffect(() => {
    now.current = text
  })
  useEffect(() => {
    if (box.current) registerBox(box.current, () => now.current())
  }, [box])
  return (
    <button
      type="button"
      className="easy-prompts"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (box.current) setBox(box.current)
        openPromptLibrary()
      }}
      data-keytip="Prompt library"
      data-keytip-keys="⌘P"
      data-keytip-hint="Prompts you use again and again"
      aria-label="Prompt library"
      aria-keyshortcuts="Meta+P"
    >
      <LibraryGlyph />
    </button>
  )
}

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
