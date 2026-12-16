import { useCallback, useEffect, useMemo, useState } from 'react'
import { useStore } from '../state'
import { ProjectIcon } from './ProjectIcon'
import { useProjectIcon } from '../hooks/useProjectIcon'
import { ArchiveGlyph } from './ArchiveGlyph'
import './archived.css'

/**
 * Archived chats (main/chat-archive.ts): the one place they are listed. Kept whole, so a click
 * opens one as it was, without bringing it back; Unarchive puts it back in its lists, and so
 * does sending it a message. Search finds them by title or project. The active workspace only,
 * like every other list.
 */

type Row = Awaited<ReturnType<typeof window.cove.chatArchivedList>>[number]

const DESK = '__desktop_chat__'

function ago(ts: number, now: number): string {
  const m = Math.max(0, Math.round((now - ts) / 60_000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d < 31) return d === 1 ? 'yesterday' : `${d} days ago`
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export function ArchivedView({ visible }: { visible: boolean }): React.JSX.Element {
  const tree = useStore((s) => s.tree)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [query, setQuery] = useState('')
  const now = Date.now()

  const load = useCallback(() => {
    void window.cove.chatArchivedList().then(setRows)
  }, [])
  useEffect(() => {
    load()
    const off = window.cove.onChatArchived?.(() => load())
    // Another workspace on screen: its archived chats instead.
    const offSpace = window.cove.onProjectsChanged?.(() => load())
    return () => {
      off?.()
      offSpace?.()
    }
  }, [load])

  const projects = useMemo(() => {
    const m = new Map<string, { name: string; path: string; kind: string }>()
    for (const g of tree)
      for (const w of g.workspaces) m.set(w.id, { name: w.name, path: w.path, kind: w.kind })
    return m
  }, [tree])

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return (rows ?? []).filter((r) => {
      if (!words.length) return true
      const hay = `${r.title ?? 'New chat'} ${projects.get(r.workspaceId)?.name ?? 'Chats'}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
  }, [rows, query, projects])

  const open = async (r: Row): Promise<void> => {
    const store = useStore.getState()
    // Its list may not be loaded yet (a project never opened this run).
    await store.loadChats(r.workspaceId)
    if (r.workspaceId === DESK) {
      store.selectChat(r.workspaceId, r.id)
      window.dispatchEvent(new CustomEvent('cove:open-chats'))
      return
    }
    store.setActive(r.workspaceId)
    store.selectChat(r.workspaceId, r.id)
  }
  const unarchive = (r: Row): void => {
    // Gone from here at once; the list reloads when main says so.
    setRows((list) => (list ?? []).filter((x) => x.id !== r.id))
    void window.cove.chatArchive([r.id], false)
  }

  if (!visible) return <></>
  const count = rows?.length ?? 0
  return (
    <div className="arc" data-testid="archived-view">
      <div className="arc-head">
        <h1>Archived</h1>
        <span className="arc-sub">
          {count === 0
            ? 'Nothing archived'
            : `${count} ${count === 1 ? 'chat' : 'chats'} · kept whole, back in your lists when you write in one`}
        </span>
      </div>
      {count > 0 && (
        <input
          className="arc-search"
          type="search"
          placeholder="Search archived chats"
          value={query}
          autoFocus
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.stopPropagation()
              setQuery('')
            }
          }}
        />
      )}
      <div className="arc-body">
        {rows && count === 0 && (
          <div className="arc-empty">
            <ArchiveGlyph size={28} />
            <p>No archived chats.</p>
            <p className="arc-empty-hint">
              Archive a chat from its right-click menu or its ⋯ in the sidebar. It leaves your lists
              and waits here, whole.
            </p>
          </div>
        )}
        {count > 0 && shown.length === 0 && (
          <div className="arc-empty">
            <p>No archived chat matches “{query.trim()}”.</p>
          </div>
        )}
        <ul className="arc-list">
          {shown.map((r) => (
            <ArchivedRow
              key={r.id}
              row={r}
              project={projects.get(r.workspaceId)}
              when={ago(r.archivedAt, now)}
              onOpen={() => void open(r)}
              onUnarchive={() => unarchive(r)}
            />
          ))}
        </ul>
      </div>
    </div>
  )
}

function ArchivedRow({
  row,
  project,
  when,
  onOpen,
  onUnarchive
}: {
  row: Row
  project: { name: string; path: string; kind: string } | undefined
  when: string
  onOpen: () => void
  onUnarchive: () => void
}): React.JSX.Element {
  const icon = useProjectIcon(row.workspaceId, project?.path ?? '', project?.kind ?? '')
  return (
    <li className="arc-row" data-chat-id={row.id}>
      <button className="arc-open" onClick={onOpen} title="Open">
        <span className="arc-icon">
          {project ? (
            <ProjectIcon icon={icon} kind={project.kind} size={22} />
          ) : (
            <ChatGlyph />
          )}
        </span>
        <span className="arc-text">
          <span className="arc-title">{row.title || 'New chat'}</span>
          <span className="arc-where">
            {project?.name ?? 'Chats'} · archived {when}
          </span>
        </span>
      </button>
      <button className="arc-unarchive" onClick={onUnarchive} data-testid="unarchive">
        Unarchive
      </button>
    </li>
  )
}

function ChatGlyph(): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3">
      <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" strokeLinejoin="round" />
    </svg>
  )
}
