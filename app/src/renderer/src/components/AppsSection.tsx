import { useState } from 'react'
import type { UserApp } from '../../../shared/user-apps'
import { showLocalMenu } from '../lib/local-menu'
import { askNewApp, deleteApp, openApp, undoApp, useUserApps } from '../lib/user-apps'
import { useStore } from '../state'
import { AppTile } from './AppTile'

/** What can be done with an app, wherever it is right-clicked or its ··· is pressed. */
export function appMenu(app: UserApp, x: number, y: number, rename: () => void): void {
  showLocalMenu(x, y, [
    { label: 'Rename…', run: rename },
    { label: 'Undo last change', enabled: app.undo > 0, run: () => void undoApp(app.id) },
    { label: 'Move to Trash…', run: () => void deleteApp(app) }
  ])
}

/** An app's name being typed; Return keeps it, Esc does not. */
export function AppName({ app, done, className }: { app: UserApp; done: () => void; className: string }): React.JSX.Element {
  const [name, setName] = useState(app.name)
  return (
    <input
      className={className}
      aria-label="App name"
      value={name}
      autoFocus
      maxLength={40}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => {
        const n = name.trim()
        if (n && n !== app.name) void window.cove.userApps.rename(app.id, n)
        done()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setName(app.name)
          done()
        }
      }}
    />
  )
}

/** Apps: what the person had made for them, one click from anywhere. */
export function AppsSection(): React.JSX.Element {
  const apps = useUserApps((s) => s.apps)
  const onScreen = useStore((s) => (s.overlay === 'chats' ? s.activeChatId : null))
  const busy = useStore((s) => s.busy)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebar.appsCollapsed') === '1')
  const toggle = (): void =>
    setCollapsed((v) => {
      localStorage.setItem('sidebar.appsCollapsed', v ? '0' : '1')
      return !v
    })
  return (
    <div className="sidebar-chats sidebar-apps" data-testid="sidebar-apps">
      <div className="sidebar-group-head tabs-head sidebar-chats-head">
        <button
          className="sidebar-chats-toggle"
          onClick={toggle}
          aria-expanded={!collapsed}
          title={collapsed ? 'Show apps' : 'Hide apps'}
        >
          <svg className="sidebar-conductor-mark" width="12" height="12" viewBox="0 0 12 12" preserveAspectRatio="xMinYMid meet" aria-hidden>
            <path
              d="M1.5 1.5h3.5v3.5H1.5zM7 1.5h3.5v3.5H7zM1.5 7h3.5v3.5H1.5zM7 7h3.5v3.5H7z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.1"
              strokeLinejoin="round"
            />
          </svg>
          <span className="sidebar-group-title">Apps</span>
          <span className="sidebar-chats-caret" style={{ transform: collapsed ? 'rotate(-90deg)' : 'none' }}>
            <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </span>
          {collapsed && apps.length > 0 && <span className="sidebar-chats-count">{apps.length}</span>}
        </button>
        <span className="sidebar-head-actions">
          <button className="group-add" title="New app" aria-label="New app" onClick={askNewApp}>
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <path d="M8 3v10M3 8h10" />
            </svg>
          </button>
        </span>
      </div>
      {!collapsed &&
        apps.map((a) => {
          const on = !!onScreen && Object.values(onScreen).includes(a.chatId)
          return (
            <div
              key={a.id}
              className={`sidebar-item uapp-row ${on ? 'active' : ''}`}
              data-app-id={a.id}
              role="button"
              tabIndex={0}
              aria-current={on || undefined}
              title={a.name}
              onClick={() => openApp(a.id)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return
                e.preventDefault()
                openApp(a.id)
              }}
              onDoubleClick={() => setRenaming(a.id)}
              onContextMenu={(e) => {
                e.preventDefault()
                appMenu(a, e.clientX, e.clientY, () => setRenaming(a.id))
              }}
            >
              <AppTile app={a} />
              {renaming === a.id ? (
                <AppName app={a} done={() => setRenaming(null)} className="sidebar-item-rename" />
              ) : (
                <span className="sidebar-item-name">{a.name}</span>
              )}
              {busy[a.chatId]?.generating && <span className="chat-tree-spinner" title="Being changed…" />}
            </div>
          )
        })}
      {!collapsed && (
        <button className="sidebar-item uapp-row uapp-new" data-testid="new-app" onClick={askNewApp}>
          <span className="uapp-plus" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <path d="M8 3v10M3 8h10" />
            </svg>
          </span>
          <span className="sidebar-item-name">New app…</span>
        </button>
      )}
    </div>
  )
}
