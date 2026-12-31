import { appOfChat, showApps, useUserApps } from '../lib/user-apps'
import { useStore } from '../state'

/** Agents, one row like Today and Routines: the page (the agent store) holds them, the row says when one wants the person. */
export function AppsRow({ covered = false }: { covered?: boolean }): React.JSX.Element {
  const apps = useUserApps((s) => s.apps)
  const asks = useStore((s) => s.guardrailAsks)
  const onPage = useStore((s) => s.overlay === 'apps') && !covered
  const inApp =
    useStore((s) =>
      s.overlay === 'chats' ? Object.values(s.activeChatId).some((c) => !!appOfChat(apps, c)) : false
    ) && !covered
  const needs = apps.filter((a) => asks.some((q) => q.sessionId === a.chatId)).length
  const unsaved = apps.some((a) => a.unsaved)
  return (
    <button
      className={`sidebar-dash-row sidebar-apps-row ${onPage || inApp ? 'on' : ''}`}
      data-testid="sidebar-apps"
      aria-current={onPage ? 'page' : inApp || undefined}
      title="Your agents, and the agent store. The Conductor’s agents are in its own list."
      onClick={showApps}
    >
      <svg
        className="sidebar-dash-icon"
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M2.2 2.2h4.6v4.6H2.2zM9.2 2.2h4.6v4.6H9.2zM2.2 9.2h4.6v4.6H2.2zM9.2 9.2h4.6v4.6H9.2z" />
      </svg>
      Agents
      {/* Each of them on its own: an app that asks something must not hide that another one is not saved. */}
      {unsaved && <span className="sidebar-dash-badge">Not saved</span>}
      {needs > 0 && <span className="sidebar-dash-badge">{needs} needs you</span>}
      {!unsaved && !needs && apps.some((a) => a.working) && (
        <span className="chat-tree-spinner" title="One of your agents is working…" />
      )}
    </button>
  )
}
