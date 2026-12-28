import { useEffect, useRef, useState } from 'react'
import { closeNewApp, sayInApp, useUserApps } from '../lib/user-apps'
import { useStore } from '../state'
import { ProviderLogo } from './ProviderLogo'
import { FieldMic } from './FieldMic'

const IDEAS: [string, string][] = [
  ['Reading list', 'A reading list: books I want to read, am reading and finished, with a rating and a note for each.'],
  ['Workout log', 'A workout log: what I did each day with sets and weights, and how each exercise is getting on.'],
  ['Birthdays', 'A birthday list that shows whose birthday is next, how many days are left and how old they turn.']
]
const AGENT: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Gemini' }

/** "What should your app do?": one sentence, and an agent builds it while the person watches. */
export function NewAppSheet(): React.JSX.Element {
  const [text, setText] = useState(() => useUserApps.getState().draft)
  const [files, setFiles] = useState<{ path: string; name: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const provider = useStore((s) => s.provider)
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  const box = useRef<HTMLTextAreaElement>(null)
  const pick = useRef<HTMLInputElement>(null)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    enter()
    return () => {
      exit()
      // Back to where the person was, unless the new app has the keyboard by now.
      if (!document.activeElement || document.activeElement === document.body) before?.focus?.()
    }
  }, [enter, exit])

  const make = async (): Promise<void> => {
    if (busy || !text.trim()) return
    setBusy(true)
    setError('')
    const brief = text.trim() + (files.length ? `\n\nAttached files:\n${files.map((f) => f.path).join('\n')}` : '')
    const made = await window.cove.userApps.make(brief).catch(() => null)
    if (!made) {
      setBusy(false)
      setError('The app could not be started. Try again.')
      return
    }
    if (made.error) sayInApp(made.id, made.error)
    closeNewApp()
  }
  const add = (list: FileList | File[] | null): void => {
    const more = [...(list ?? [])].flatMap((f) => {
      const path = window.cove.getPathForFile(f)
      return path ? [{ path, name: f.name }] : []
    })
    setFiles((was) => [...was, ...more.filter((m) => !was.some((w) => w.path === m.path))])
  }

  return (
    <div className="sc-scrim" onMouseDown={(e) => e.target === e.currentTarget && !text.trim() && closeNewApp()}>
      <div
        ref={card}
        className="sc-modal uapp-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="uapp-ask"
        data-testid="new-app-sheet"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          add(e.dataTransfer.files)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            closeNewApp()
          }
          if (e.key !== 'Tab') return
          // Tab stays in the sheet.
          const all = [...card.current!.querySelectorAll<HTMLElement>('button:not(:disabled), textarea')]
          const [first, last] = [all[0], all[all.length - 1]]
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault()
            last.focus()
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault()
            first.focus()
          }
        }}
      >
        <h2 id="uapp-ask">What should your app do?</h2>
        <div className="uapp-ask">
          <textarea
            ref={box}
            autoFocus
            rows={3}
            aria-labelledby="uapp-ask"
            placeholder="Keep a list of what’s in the freezer, with dates, and tell me what to use up first."
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              void make()
            }}
          />
          {files.length > 0 && (
            <div className="uapp-files">
              {files.map((f) => (
                <span key={f.path} className="uapp-file" title={f.path}>
                  {f.name}
                  <button
                    aria-label={`Remove ${f.name}`}
                    onClick={() => setFiles((was) => was.filter((w) => w.path !== f.path))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="uapp-ask-foot">
            <button className="uapp-add" onClick={() => pick.current?.click()}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.7 17.2a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7" />
              </svg>
              Add a file
            </button>
            <input
              ref={pick}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                add(e.target.files)
                e.target.value = ''
                box.current?.focus()
              }}
            />
            <FieldMic field={() => box.current} setValue={setText} />
          </div>
        </div>
        <div className="uapp-ideas">
          <span>Or try</span>
          {IDEAS.map(([name, brief]) => (
            <button
              key={name}
              onClick={() => {
                setText(brief)
                box.current?.focus()
              }}
            >
              {name}
            </button>
          ))}
        </div>
        {error && (
          <p className="uapp-error" role="alert">
            {error}
          </p>
        )}
        <div className="uapp-sheet-foot">
          <ProviderLogo provider={provider} size={15} />
          <span>{AGENT[provider] ?? 'Your agent'} builds it while you watch</span>
          <button className="uapp-cancel" onClick={closeNewApp}>
            Cancel
          </button>
          <button className="uapp-make" disabled={busy || !text.trim()} onClick={() => void make()}>
            Make it <kbd aria-hidden="true">⏎</kbd>
          </button>
        </div>
      </div>
    </div>
  )
}
