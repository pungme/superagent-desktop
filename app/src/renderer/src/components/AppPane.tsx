import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { UserApp } from '../../../shared/user-apps'
import { doneByAgent } from '../../../shared/app-catalog'
import { isInboxApp } from '../../../shared/inbox'
import { appBack, appMenu, changeApp, setAppSolo, showApps, undoApp, useUserApps } from '../lib/user-apps'
import { useStore } from '../state'
import { isMeetingsApp } from '../../../shared/meetings'
import { AppName } from './AppName'
import { MacButton } from './AppMac'
import { AppTile } from './AppTile'
import { InboxView } from './inbox/InboxView'

/**
 * Where an app shows. Its page is a native view main owns (main/user-app-view.ts), drawn above
 * all HTML: this box only says where, and shows a still of it while something of the window's own
 * (a menu, a sheet) has to be seen over it.
 */
export function AppPane(o: { app: UserApp; visible: boolean }): React.JSX.Element {
  // Inbox is drawn by this window, not by a page (components/inbox/).
  return isInboxApp(o.app) ? <InboxView {...o} /> : <PagePane {...o} />
}
function PagePane({ app, visible }: { app: UserApp; visible: boolean }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef('')
  const covered = useStore((s) => s.overlayCount > 0)
  const gone = useUserApps((s) => !!s.gone[app.id])
  const [still, setStill] = useState<string | null>(null)
  const { id } = app
  const shown = visible && !gone

  const sync = useCallback((): void => {
    const r = box.current?.getBoundingClientRect()
    if (!r || r.width < 2 || r.height < 2) return
    const b = { x: r.left, y: r.top, width: r.width, height: r.height }
    const key = `${b.x},${b.y},${b.width},${b.height}`
    if (key === last.current) return
    last.current = key
    window.cove.userApps.place(id, b)
  }, [id])
  const away = useCallback((): void => {
    last.current = ''
    window.cove.userApps.place(id, null)
  }, [id])

  // Off screen in the same frame as what replaces it.
  useLayoutEffect(() => {
    if (!shown) return
    return away
  }, [shown, away])

  useEffect(() => {
    if (!shown) return
    if (covered) {
      let on = true
      // The picture first, then the page steps aside; never longer than a blink.
      const go = (): void => {
        if (on) away()
        on = false
      }
      const t = setTimeout(go, 200)
      void window.cove.userApps.still(id).then((s) => {
        if (!on) return
        setStill(s)
        requestAnimationFrame(go)
      })
      return () => {
        on = false
        clearTimeout(t)
      }
    }
    last.current = ''
    sync()
    const t = setTimeout(() => setStill(null), 150)
    const raf = requestAnimationFrame(() => requestAnimationFrame(sync))
    const ro = new ResizeObserver(sync)
    if (box.current) ro.observe(box.current)
    window.addEventListener('resize', sync)
    window.addEventListener('cove:layout-moved', sync)
    const offBack = window.cove.onBrowserResync(() => {
      last.current = ''
      sync()
    })
    // A pane can move without changing size, which no observer reports.
    const tick = setInterval(sync, 500)
    return () => {
      clearTimeout(t)
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', sync)
      window.removeEventListener('cove:layout-moved', sync)
      offBack()
      clearInterval(tick)
    }
  }, [shown, covered, id, sync, away])

  return (
    <div ref={box} className="uapp-pane" data-testid="app-pane" data-app-id={id} data-native-pane>
      {gone ? (
        <div className="uapp-gone">
          <p>Its page stopped. {app.unsaved ? UNSAVED : 'What you entered is saved.'}</p>
          <button className="uapp-make" onClick={() => appBack(id)}>
            Open it again
          </button>
        </div>
      ) : (
        still && covered && <img src={still} alt="" draggable={false} />
      )}
    </div>
  )
}

const UNSAVED = 'Not saved yet, trying again. Free some disk space before you quit.'
const KEPT =
  'Superagent asks before another chat looks inside one of your agents. A chat that can run commands on your Mac could still find the file, as it could any other file of yours. This agent can read what you keep in it: be careful with text from strangers.'

/** An app's own bar: whose page this is, and what can be done to it. */
export function AppBar({ app }: { app: UserApp }): React.JSX.Element {
  const [renaming, setRenaming] = useState(false)
  const note = useUserApps((s) => (s.note?.id === app.id ? s.note.text : null))
  const { working } = app
  return (
    <div className="workspace-toolbar plain-toolbar uapp-bar" data-testid="app-bar">
      <button className="uapp-act uapp-back" title="All your agents" onClick={showApps}>
        ‹ Agents
      </button>
      <AppTile app={app} />
      {renaming ? (
        <AppName app={app} done={() => setRenaming(false)} className="uapp-bar-rename" />
      ) : (
        <span className="workspace-title" onDoubleClick={() => setRenaming(true)}>
          {app.name}
        </span>
      )}
      <span className={`uapp-where${app.unsaved ? ' unsaved' : ''}`} role="status" title={app.unsaved ? UNSAVED : KEPT}>
        {app.unsaved ? UNSAVED : note ?? (working && !app.agent ? (app.empty ? 'Being built…' : 'Being changed…') : app.agent?.offer ? 'Files stay on this Mac' : 'Saved on this Mac')}
      </span>
      <div className="workspace-toolbar-spacer" />
      {!isMeetingsApp(app) && <AppActions app={app} onRename={() => setRenaming(true)} />}
    </div>
  )
}

/** Undo, reload, ··· and Change: in the app's bar, and in its window's header in a split. */
export function AppActions({
  app,
  onRename,
  chat
}: {
  app: UserApp
  onRename?: () => void
  /** A narrow window of a split keeps its own answer to "is the chat showing". */
  chat?: { on: boolean; set: (on: boolean) => void }
}): React.JSX.Element {
  const folded = useUserApps((s) => !!s.solo[app.id])
  const solo = chat ? !chat.on : folded
  const { working } = app
  const page = !isInboxApp(app)
  return (
    <>
      <MacButton app={app} words={!!onRename} />
      {chat && app.unsaved && (
        <span className="uapp-where unsaved" role="status" title={UNSAVED}>
          Not saved yet
        </span>
      )}
      {app.aside && (
        <button
          className="uapp-act"
          title="The same entries were changed somewhere else since, and those were kept. See or copy what a page on this Mac had."
          onClick={() => void window.cove.userApps.aside(app.id)}
        >
          Older entries
        </button>
      )}
      {page && <button
        className="uapp-act"
        disabled={app.undo === 0 || working}
        title={
          working
            ? 'It is being changed right now'
            : app.undo === 0
              ? 'No change to undo yet'
              : 'Back to how it was before the last change. What you entered stays.'
        }
        aria-label="Undo last change"
        onClick={() => void undoApp(app.id)}
      >
        <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M5.5 3L2.5 6l3 3M2.8 6h6.7a3.7 3.7 0 0 1 0 7.4H6" />
        </svg>
        {onRename && <span className="uapp-act-words">Undo last change</span>}
      </button>}
      {page && <button className="uapp-act" title="Reload its page" aria-label="Reload its page" onClick={() => window.cove.userApps.reload(app.id)}>
        <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13.5 8a5.5 5.5 0 1 1-1.8-4.1M13.8 2.2v3h-3" />
        </svg>
      </button>}
      {onRename && (
        <button
          className="uapp-act"
          title="Rename or delete"
          aria-label="More for this agent"
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            appMenu(app, r.left, r.bottom + 4, onRename)
          }}
        >
          <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="1.8" />
          </svg>
        </button>
      )}
      {(onRename || chat) && !solo && <button className="uapp-act" aria-label="Hide the chat" title="Hide the chat"
        onClick={() => chat ? chat.set(false) : setAppSolo(app.id, true)}>×</button>}
      {(onRename || chat) && (
        <button
          className={`uapp-act uapp-change ${solo ? '' : 'on'}`}
          aria-expanded={!solo}
          title={doneByAgent(app) ? 'Ask this agent in its chat' : 'Change this agent in its chat'}
          onClick={() => { chat?.set(true); changeApp(app.id) }}
        >
          <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 2.8c-3.2 0-5.8 2.1-5.8 4.8 0 1.3.6 2.4 1.6 3.3l-.6 2.5 2.7-1.2c.7.2 1.4.3 2.1.3 3.2 0 5.8-2.2 5.8-4.9S11.2 2.8 8 2.8z" />
          </svg>
          {doneByAgent(app) ? 'Ask' : 'Change'}
        </button>
      )}
    </>
  )
}
