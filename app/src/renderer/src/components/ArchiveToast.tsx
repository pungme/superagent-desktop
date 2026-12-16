import { useEffect, useState } from 'react'
import { useStore } from '../state'
import './archived.css'

const SHOW_MS = 6000
const REFUSED_MS = 8000

type Toast = {
  at: number
  text: string
  /** Undo brings these back; absent for a refusal, which has nothing to undo. */
  chatIds?: string[]
  projectId?: string
}

/**
 * After a chat or a project is archived (menu, ⋯, ⌘K, the phone): "Archived “title” · Undo · Show",
 * so nothing just vanishes. Undo brings it back; Show opens the Archived view. A project that could
 * not be archived (something in it runs) gets the reason here instead.
 */
export function ArchiveToast(): React.JSX.Element | null {
  const [toast, setToast] = useState<Toast | null>(null)

  useEffect(() => {
    const offChat = window.cove.onChatArchived?.(({ chatIds, archived }) => {
      if (!archived) {
        setToast((t) => (t?.chatIds?.some((id) => chatIds.includes(id)) ? null : t))
        return
      }
      const all = Object.values(useStore.getState().chats).flat()
      const title =
        chatIds.length === 1
          ? all.find((c) => c.id === chatIds[0])?.title || 'New chat'
          : `${chatIds.length} chats`
      setToast({ chatIds, text: `Archived “${title}”`, at: Date.now() })
    })
    const offProject = window.cove.onProjectArchived?.(({ workspaceId, name, archived }) => {
      if (!archived) {
        setToast((t) => (t?.projectId === workspaceId ? null : t))
        return
      }
      setToast({ projectId: workspaceId, text: `Archived ${name}`, at: Date.now() })
    })
    const offRefused = window.cove.onProjectArchiveRefused?.(({ why }) =>
      setToast({ text: why, at: Date.now() })
    )
    return () => {
      offChat?.()
      offProject?.()
      offRefused?.()
    }
  }, [])

  useEffect(() => {
    if (!toast) return
    const undoable = Boolean(toast.chatIds || toast.projectId)
    const t = setTimeout(
      () => setToast((x) => (x?.at === toast.at ? null : x)),
      undoable ? SHOW_MS : REFUSED_MS
    )
    return () => clearTimeout(t)
  }, [toast])

  if (!toast) return null
  const undoable = Boolean(toast.chatIds || toast.projectId)
  return (
    <div
      className={`arc-toast${undoable ? '' : ' refused'}`}
      role="status"
      data-testid="archive-toast"
    >
      <span className="arc-toast-text">{toast.text}</span>
      {undoable ? (
        <>
          <button
            onClick={() => {
              if (toast.chatIds) void window.cove.chatArchive(toast.chatIds, false)
              if (toast.projectId) void window.cove.projectArchive(toast.projectId, false)
              setToast(null)
            }}
          >
            Undo
          </button>
          <button
            onClick={() => {
              window.dispatchEvent(new CustomEvent('cove:open-archived'))
              setToast(null)
            }}
          >
            Show
          </button>
        </>
      ) : (
        <button onClick={() => setToast(null)}>OK</button>
      )}
    </div>
  )
}
