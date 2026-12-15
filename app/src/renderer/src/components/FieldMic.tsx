import { useCallback, useRef } from 'react'
import { dictationBusy, useDictation } from '../lib/dictation'
import './field-mic.css'

/**
 * The same dictation as the main message box (lib/dictation.ts: Apple's speech
 * helper, Whisper as the fallback), as one button for any plain input or
 * textarea — the floating chat, the start screen, an agent card's composer.
 * Hold to talk, or click to keep listening and click again to finish; Esc
 * throws it away. The words go in at the caret.
 */
export function FieldMic({
  field,
  setValue,
  className = ''
}: {
  /** The input or textarea the words go into. */
  field: () => HTMLInputElement | HTMLTextAreaElement | null
  /** Receives the new text (and the caret to put back). */
  setValue: (next: string) => void
  className?: string
}): React.JSX.Element {
  const dictation = useDictation()
  const atRef = useRef(0)
  const downAtRef = useRef(0)
  const handsFreeRef = useRef(false)

  const start = useCallback((): void => {
    if (dictation.state !== 'idle') return
    const el = field()
    atRef.current = el ? (el.selectionStart ?? el.value.length) : 0
    void dictation.start()
  }, [dictation, field])

  const finish = useCallback((): void => {
    if (dictation.state !== 'recording') return
    void dictation.stop().then((text) => {
      if (!text) return
      const el = field()
      const cur = el?.value ?? ''
      const at = Math.min(atRef.current, cur.length)
      const before = cur.slice(0, at)
      const spacer = before && !/\s$/.test(before) ? ' ' : ''
      setValue(before + spacer + text + cur.slice(at))
      requestAnimationFrame(() => {
        el?.focus()
        const end = at + spacer.length + text.length
        el?.setSelectionRange(end, end)
      })
    })
  }, [dictation, field, setValue])

  const recording = dictation.state === 'recording'
  const busy = dictationBusy(dictation.state)
  const title = recording
    ? 'Listening — release (or click) to finish, Esc to discard'
    : busy
      ? 'Turning your speech into text…'
      : 'Hold to dictate, or click to keep listening'

  return (
    <>
      <button
        type="button"
        className={`field-mic ${recording ? 'recording' : ''} ${className}`}
        data-testid="field-mic"
        title={title}
        aria-label="Dictate"
        disabled={busy}
        onPointerEnter={dictation.prepare}
        onMouseDown={(e) => e.preventDefault()} // keep the caret in the field
        onPointerDown={() => {
          if (recording) {
            finish()
            return
          }
          downAtRef.current = Date.now()
          handsFreeRef.current = false
          start()
        }}
        onPointerUp={() => {
          if (Date.now() - downAtRef.current < 350) {
            handsFreeRef.current = true
            return
          }
          finish()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && recording) {
            e.preventDefault()
            e.stopPropagation()
            dictation.cancel()
          }
        }}
      >
        {recording ? (
          <span className="field-mic-wave" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <i
                key={i}
                style={{
                  height: `${Math.min(13, 3 + dictation.level * 22 * (i === 1 || i === 2 ? 1 : 0.6))}px`
                }}
              />
            ))}
          </span>
        ) : busy ? (
          <span className="field-mic-spin" />
        ) : (
          <svg
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.3}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="6" y="1.8" width="4" height="7.4" rx="2" />
            <path d="M3.6 7.2v.8a4.4 4.4 0 0 0 8.8 0v-.8" />
            <path d="M8 12.4v1.8" />
          </svg>
        )}
      </button>
      {dictation.error && (
        <span className="field-mic-err" role="status" title={dictation.error}>
          Dictation failed
        </span>
      )}
    </>
  )
}
