import { useEffect, useRef, useState } from 'react'
import { useStore } from '../state'
import { openConductor } from '../lib/open-conductor'
import { AgentRef } from './AgentRef'
import { REMOVE_UNDO_MS, removeWords, type RemovePreview } from '../../../shared/conductor-remove'
import './bulk-delete.css'
import './remove-conductor.css'

/**
 * Removing a project's Conductor (shared/conductor-remove.ts): one calm sheet that names the
 * project, says what stops and what stays and lists the agents that keep working; then a toast
 * with a few seconds of Undo. Opened by `cove:remove-conductor` (the sidebar card's menus, the
 * project's right-click menu, the Conductor view's header, Settings → Conductor, ⌘K).
 */
export function RemoveConductorLayer(): React.JSX.Element | null {
  const [preview, setPreview] = useState<RemovePreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState<{ ws: string; text: string; at: number } | null>(null)
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const on = (e: Event): void => {
      const ws = (e as CustomEvent<{ workspaceId?: string }>).detail?.workspaceId
      if (!ws) return
      void window.cove.conductorRemovePreview(ws).then((p) => {
        setError('')
        setBusy(false)
        setPreview(p)
      })
    }
    window.addEventListener('cove:remove-conductor', on)
    return () => window.removeEventListener('cove:remove-conductor', on)
  }, [])

  // The sheet holds native views (a browser pane) back, and takes Esc.
  useEffect(() => {
    if (!preview) return
    enter()
    cancelRef.current?.focus()
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setPreview(null)
      }
    }
    window.addEventListener('keydown', k, true)
    return () => {
      window.removeEventListener('keydown', k, true)
      exit()
    }
  }, [preview, enter, exit])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast((x) => (x === toast ? null : x)), REMOVE_UNDO_MS)
    return () => clearTimeout(t)
  }, [toast])

  const remove = async (): Promise<void> => {
    if (!preview || busy) return
    setBusy(true)
    const ws = preview.workspaceId
    const words = removeWords(preview)
    const r = await window.cove.conductorRemove(ws).catch((err: unknown) => ({
      ok: false,
      running: 0,
      error: String(err)
    }))
    setBusy(false)
    if (!r.ok) {
      setError(r.error || 'Could not remove it')
      return
    }
    const s = useStore.getState()
    // An agent opened in that Conductor has nowhere to sit now.
    if (s.dock?.ws === ws) s.setDock(null)
    await s.refreshChats()
    setPreview(null)
    setToast({ ws, text: words.done, at: Date.now() })
  }

  const undo = async (ws: string): Promise<void> => {
    setToast(null)
    const ok = await window.cove.conductorRestore(ws)
    await useStore.getState().refreshChats()
    if (ok) await openConductor(ws)
  }

  const words = preview ? removeWords(preview) : null
  const shown = preview?.running.slice(0, 6) ?? []
  const more = (preview?.running.length ?? 0) - shown.length
  return (
    <>
      {preview && words && (
        <div
          className="sc-scrim"
          onMouseDown={(e) => e.target === e.currentTarget && setPreview(null)}
        >
          <div
            className="sc-modal rc-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="rc-title"
            data-testid="remove-conductor"
          >
            <div className="rc-mark" aria-hidden="true">
              <svg
                viewBox="0 0 16 16"
                width="22"
                height="22"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              >
                <circle cx="3.5" cy="8" r="1.6" />
                <circle cx="12.5" cy="3.5" r="1.6" />
                <circle cx="12.5" cy="12.5" r="1.6" />
                <path
                  d="M5 7.4C8 6.6 9 4.6 11 4M5 8.6c3 .8 4 2.8 6 3.4"
                  strokeDasharray="1.6 1.8"
                />
              </svg>
            </div>
            <h2 id="rc-title">{words.title}</h2>
            <div className="rc-group" data-testid="remove-conductor-stops">
              <div className="rc-label">Stops</div>
              <ul>
                {words.stops.map((t) => (
                  <li key={t} className="rc-stop">
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="rc-group" data-testid="remove-conductor-stays">
              <div className="rc-label">Stays</div>
              <ul>
                {words.stays.map((t) => (
                  <li key={t} className="rc-stay">
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            {words.runningHead && (
              <div className="rc-running" data-testid="remove-conductor-running">
                <div className="rc-running-head">{words.runningHead}</div>
                <ul>
                  {shown.map((a) => (
                    <li key={a.chatId}>
                      <span className="rc-dot" aria-hidden="true" />
                      {a.ref && <AgentRef s={{ title: a.title, ticket: null, key: a.ref }} />}
                      <span className="rc-title">{a.title}</span>
                    </li>
                  ))}
                  {more > 0 && <li className="rc-more">+{more} more</li>}
                </ul>
              </div>
            )}
            {error && <p className="rc-error">{error}</p>}
            <div className="rc-buttons">
              <button
                ref={cancelRef}
                className="rc-btn"
                onClick={() => setPreview(null)}
                data-testid="remove-conductor-cancel"
              >
                Cancel
              </button>
              <button
                className="rc-btn rc-danger"
                disabled={busy}
                onClick={() => void remove()}
                data-testid="remove-conductor-confirm"
              >
                {busy ? 'Removing…' : words.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
      {toast && (
        <div className="bd-toast rc-toast" role="status" data-testid="remove-conductor-toast">
          <span className="bd-text">{toast.text}</span>
          <button
            className="bd-undo"
            onClick={() => void undo(toast.ws)}
            data-testid="remove-conductor-undo"
          >
            Undo
          </button>
          <span className="bd-bar" style={{ animationDuration: `${REMOVE_UNDO_MS}ms` }} />
        </div>
      )}
    </>
  )
}
