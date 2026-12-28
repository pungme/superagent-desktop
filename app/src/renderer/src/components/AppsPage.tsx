import { useEffect, useRef, useState } from 'react'
import {
  APP_TOUCHES,
  BUILDS,
  BUILDS_HIDDEN_KEY,
  CATALOG,
  type CatalogApp
} from '../../../shared/app-catalog'
import { APP_FILE_EXT } from '../../../shared/user-app-package'
import type { UserApp } from '../../../shared/user-apps'
import {
  addOurApp,
  appMenu,
  askNewApp,
  askSend,
  deleteApp,
  openApp,
  openAppFile,
  setAppsView,
  useUserApps
} from '../lib/user-apps'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { useStore } from '../state'
import { AppName } from './AppName'
import { AppTile } from './AppTile'
import { APP_PICTURES } from './app-pictures'

const BUILDS_TILE = { icon: 'app', color: 'purple' } as const

const madeBy = (a: UserApp): string =>
  a.origin === 'ours'
    ? 'From Superagent'
    : a.origin === 'received'
      ? 'From someone else'
      : 'Made by you'

/** Apps: the person's own first, one click each, then ours to add. The box searches both, or becomes a wish. */
export function AppsPage(): React.JSX.Element {
  const view = useUserApps((s) => s.view)
  const apps = useUserApps((s) => s.apps)
  const setOverlay = useStore((s) => s.setOverlay)
  const modal = useUserApps((s) => s.asking || !!s.send || !!s.received)
  const asks = useStore((s) => s.guardrailAsks)
  const [q, setQ] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [hidden, setHidden] = useState(() => localStorage.getItem(BUILDS_HIDDEN_KEY) === '1')
  useEscapeClose(() => (view.item ? setAppsView({ item: null }) : setOverlay(null)), !modal)

  const showBuilds = (on: boolean): void => {
    if (on) localStorage.removeItem(BUILDS_HIDDEN_KEY)
    else localStorage.setItem(BUILDS_HIDDEN_KEY, '1')
    setHidden(!on)
  }
  const added = (c: CatalogApp): UserApp | undefined => apps.find((a) => a.catalogId === c.id)
  const found = (name: string, line: string): boolean =>
    `${name} ${line}`.toLowerCase().includes(q.trim().toLowerCase())
  const mineFound = apps.filter((a) => found(a.name, CATALOG.find((c) => c.id === a.catalogId)?.line ?? ''))
  // An added one is above, among the person's own.
  const ours = CATALOG.filter((c) => !added(c) && found(c.name, c.line))
  const builds = found(BUILDS.name, BUILDS.line)

  const row = (
    key: string,
    tile: Pick<UserApp, 'icon' | 'color'>,
    name: string,
    line: string,
    actions: React.ReactNode
  ): React.JSX.Element => (
    <div key={key} className="appsp-row" data-app={key}>
      <button className="appsp-open" onClick={() => setAppsView({ item: key })}>
        <AppTile app={tile} size={38} />
        <span>
          <b>{name}</b>
          <small>{line}</small>
        </span>
      </button>
      {actions}
    </div>
  )
  const addButton = (c: CatalogApp): React.JSX.Element => (
    <button className="appsp-bt" aria-label={`Add ${c.name}`} onClick={() => void addOurApp(c.id)}>
      Add
    </button>
  )
  const state = (a: UserApp): React.JSX.Element =>
    asks.some((x) => x.sessionId === a.chatId) ? (
      <small className="warn">Needs you</small>
    ) : a.unsaved ? (
      <small className="warn">Not saved</small>
    ) : (
      <small>{a.working ? (a.empty ? 'Being built…' : 'Being changed…') : madeBy(a)}</small>
    )
  const own = (a: UserApp): React.JSX.Element => (
    <div
      key={a.id}
      className="appsp-mine"
      data-app-id={a.id}
      onContextMenu={(e) => {
        e.preventDefault()
        appMenu(a, e.clientX, e.clientY, () => setRenaming(a.id))
      }}
    >
      {renaming === a.id ? (
        <div className="appsp-tile">
          <AppTile app={a} size={38} />
          <AppName app={a} done={() => setRenaming(null)} className="uapp-bar-rename" />
        </div>
      ) : (
        <button className="appsp-tile" title={a.name} onClick={() => openApp(a.id)}>
          <AppTile app={a} size={38} />
          <span>
            <b>{a.name}</b>
            {state(a)}
          </span>
        </button>
      )}
      <button
        className="appsp-more"
        aria-label={`More for ${a.name}`}
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          appMenu(a, r.left, r.bottom + 4, () => setRenaming(a.id))
        }}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" />
        </svg>
      </button>
    </div>
  )
  // Return does what the list shows first.
  const enter = (): void => {
    if (!q.trim()) return
    if (mineFound[0]) openApp(mineFound[0].id)
    else if (ours[0]) setAppsView({ item: ours[0].id })
    else if (builds) setAppsView({ item: 'builds' })
    else askNewApp(q.trim())
  }
  const buildsButton = (
    <button className="appsp-bt" onClick={() => showBuilds(hidden)}>
      {hidden ? 'Show' : 'Hide'}
    </button>
  )

  const item = (key: string): React.JSX.Element => {
    const c = CATALOG.find((x) => x.id === key)
    const mine = apps.find((a) => a.id === key) ?? (c ? added(c) : undefined)
    const isBuilds = key === 'builds'
    const tile = isBuilds ? BUILDS_TILE : (c ?? mine)
    if (!tile) return <p className="appsp-note">That app is gone.</p>
    const name = isBuilds ? BUILDS.name : (mine?.name ?? c!.name)
    const picture = c && APP_PICTURES[c.id]
    return (
      <>
        <div className="appsp-head">
          <AppTile app={tile} size={56} />
          <div>
            <h1>{name}</h1>
            <p>{isBuilds ? BUILDS.line : (c?.line ?? (mine ? madeBy(mine) : ''))}</p>
          </div>
          {isBuilds ? (
            buildsButton
          ) : mine ? (
            <>
              <button className="appsp-bt quiet" onClick={() => void deleteApp(mine)}>
                Remove
              </button>
              <button className="appsp-bt" onClick={() => askSend(mine.id)}>
                Send to someone…
              </button>
              <button className="appsp-bt go" onClick={() => openApp(mine.id)}>
                Open
              </button>
            </>
          ) : (
            <button className="appsp-bt go" onClick={() => void addOurApp(c!.id)}>
              Add
            </button>
          )}
        </div>
        <div className="appsp-item">
          {picture && (
            <picture className="appsp-pic">
              <img
                className="light"
                src={picture.light}
                alt={`${name} with a few example entries`}
              />
              <img className="dark" src={picture.dark} alt="" />
            </picture>
          )}
          <dl>
            <dt>What it can touch</dt>
            <dd>{isBuilds ? BUILDS.touches : APP_TOUCHES}</dd>
            <dt>Where you find it</dt>
            <dd>
              {isBuilds
                ? 'In projects that ship builds, beside Todo and Contacts. It shows itself there; other projects never see it.'
                : 'On this page, and with ⌘K from anywhere.'}
            </dd>
            <dt>Made by</dt>
            <dd>
              {isBuilds || c
                ? 'Superagent. New versions come with Superagent’s own updates.'
                : mine && madeBy(mine)}
              {mine?.origin === 'received' &&
                '. Superagent has not checked it. Its agent can touch only this app’s own files.'}
            </dd>
            <dt>{isBuilds ? 'If you hide it' : 'Make it yours'}</dt>
            <dd>
              {isBuilds
                ? 'It is gone from every project until you show it again. Nothing is deleted.'
                : 'Write what to change in the chat beside it. That agent can then read what you keep in it.'}
            </dd>
          </dl>
        </div>
      </>
    )
  }

  return (
    <div
      className="appsp"
      data-testid="apps-page"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        const f = [...e.dataTransfer.files].find((x) =>
          x.name.toLowerCase().endsWith(`.${APP_FILE_EXT}`)
        )
        if (f) void openAppFile(window.cove.getPathForFile(f))
      }}
    >
      <div className="appsp-bar">
        {view.item ? (
          <button className="appsp-back" onClick={() => setAppsView({ item: null })}>
            ‹ Apps
          </button>
        ) : (
          <b>Apps</b>
        )}
        <span className="appsp-space" />
        <button className="appsp-bt" onClick={() => void openAppFile()}>
          Add from a file…
        </button>
        <button className="appsp-bt go" data-testid="make-own" onClick={() => askNewApp(q.trim())}>
          Create an app
        </button>
        <button className="appsp-bt quiet" aria-label="Close" onClick={() => setOverlay(null)}>
          ✕
        </button>
      </div>
      <div className="appsp-scroll">
        <div className="appsp-col">
          {view.item ? (
            item(view.item)
          ) : (
            <>
              <Search q={q} setQ={setQ} enter={enter} />
              {(mineFound.length > 0 || !apps.length) && !(q.trim() && !apps.length) && (
                <section aria-label="Your apps">
                  <h2>Your apps</h2>
                  {apps.length ? (
                    <div className="appsp-tiles">{mineFound.map(own)}</div>
                  ) : (
                    <p className="appsp-note">
                      None yet. Create one by saying what you want, or add a ready one below.
                    </p>
                  )}
                </section>
              )}
              {(ours.length > 0 || builds) && (
                <section aria-label="Ready to add">
                  <h2>Ready to add</h2>
                  <p className="appsp-note">Made and checked by Superagent. You can change each one later.</p>
                  <div className="appsp-grid">
                    {ours.map((c) => row(c.id, c, c.name, c.line, addButton(c)))}
                    {builds && row('builds', BUILDS_TILE, BUILDS.name, BUILDS.line, buildsButton)}
                  </div>
                </section>
              )}
              {!mineFound.length && !ours.length && !builds && (
                <div className="appsp-none">
                  <b>Nothing here does that yet</b>
                  <p className="appsp-note">Your agent can make it from the words you typed.</p>
                  <button className="appsp-bt go" onClick={() => askNewApp(q.trim())}>
                    Have it made
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function Search({
  q,
  setQ,
  enter
}: {
  q: string
  setQ: (q: string) => void
  enter: () => void
}): React.JSX.Element {
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => box.current?.focus(), [])
  return (
    <input
      ref={box}
      className="appsp-search"
      aria-label="Search apps, or say what you need"
      placeholder="Search, or say what you need"
      value={q}
      onChange={(e) => setQ(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && enter()}
    />
  )
}
