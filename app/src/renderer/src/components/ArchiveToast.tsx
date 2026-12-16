import { useEffect, useState } from 'react'
import { useStore } from '../state'
import './archived.css'

const SHOW_MS = 6000

/**
 * "Archived “title” · Undo · Show": after a chat is archived (menu, ⋯, ⌘K, the phone), so it never
 * just vanishes. Undo brings it back; Show opens the Archived view.
 */
export function ArchiveToast(): React.JSX.Element | null {
  const [toast, setToast] = useState<{ ids: string[]; text: string; at: number } | null>(null)

  useEffect(() => {
    return window.cove.onChatArchived?.(({ chatIds, archived }) => {
      if (!archived) {
        setToast((t) => (t && t.ids.some((id) => chatIds.includes(id)) ? null : t))
        return
      }
      const all = Object.values(useStore.getState().chats).flat()
      const title =
        chatIds.length === 1
          ? all.find((c) => c.id === chatIds[0])?.title || 'New chat'
          : `${chatIds.length} chats`
      setToast({ ids: chatIds, text: `Archived “${title}”`, at: Date.now() })
    })
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast((x) => (x?.at === toast.at ? null : x)), SHOW_MS)
    return () => clearTimeout(t)
  }, [toast])

  if (!toast) return null
  return (
    <div className="arc-toast" role="status" data-testid="archive-toast">
      <span className="arc-toast-text">{toast.text}</span>
      <button
        onClick={() => {
          void window.cove.chatArchive(toast.ids, false)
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
    </div>
  )
}
