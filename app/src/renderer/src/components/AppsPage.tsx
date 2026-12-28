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
import { AppTile } from './AppTile'
import { APP_PICTURES } from './app-pictures'

const BUILDS_TILE = { icon: 'app', color: 'purple' } as const

const madeBy = (a: UserApp): string =>
  a.origin === 'ours'
    ? 'From Superagent'
    : a.origin === 'received'
      ? 'From someone else'
      : 'Made by you'

/** Get apps: ours, ready to add, and your own. The one box searches, or becomes a wish. */
export function AppsPage(): React.JSX.Element {
  const view = useUserApps((s) => s.view)
  const apps = useUserApps((s) => s.apps)
  const setOverlay = useStore((s) => s.setOverlay)
  const modal = useUserApps((s) => s.asking || !!s.send || !!s.received)
  const [q, setQ] = useState('')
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
  const ours = CATALOG.filter((c) => found(c.name, c.line))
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
  const addButton = (c: CatalogApp): React.JSX.Element => {
    const have = added(c)
    return have ? (
      <button className="appsp-bt" onClick={() => openApp(have.id)}>
        Open
      </button>
    ) : (
      <button className="appsp-bt" onClick={() => void addOurApp(c.id)}>
        Add
      </button>
    )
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
                : 'In your sidebar, under Apps.'}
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
                : 'Ask your agent to change it. That agent can then read what you keep in it.'}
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
          <>
            <b>Apps</b>
            <div className="appsp-seg" role="tablist">
              {(['get', 'yours'] as const).map((t) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={view.tab === t}
                  onClick={() => setAppsView({ tab: t })}
                >
                  {t === 'get' ? 'Get apps' : 'Yours'}
                </button>
              ))}
            </div>
          </>
        )}
        <span className="appsp-space" />
        <button className="appsp-bt quiet" onClick={() => void openAppFile()}>
          Open an app file…
        </button>
        <button className="appsp-bt quiet" aria-label="Close" onClick={() => setOverlay(null)}>
          ✕
        </button>
      </div>
      <div className="appsp-scroll">
        <div className="appsp-col">
          {view.item ? (
            item(view.item)
          ) : view.tab === 'yours' ? (
            <>
              {apps.map((a) =>
                row(
                  a.id,
                  a,
                  a.name,
                  madeBy(a),
                  <>
                    <button className="appsp-bt" onClick={() => askSend(a.id)}>
                      Send to someone…
                    </button>
                    <button className="appsp-bt" onClick={() => openApp(a.id)}>
                      Open
                    </button>
                  </>
                )
              )}
              {!apps.length && (
                <p className="appsp-note">No apps yet. Add one of ours, or have one made.</p>
              )}
            </>
          ) : (
            <>
              <Search q={q} setQ={setQ} />
              {(ours.length > 0 || builds) && (
                <>
                  <h2>From Superagent</h2>
                  <p className="appsp-note">Made and checked by us.</p>
                  <div className="appsp-grid">
                    {ours.map((c) => row(c.id, c, c.name, c.line, addButton(c)))}
                    {builds && row('builds', BUILDS_TILE, BUILDS.name, BUILDS.line, buildsButton)}
                  </div>
                </>
              )}
              {!ours.length && !builds && (
                <div className="appsp-none">
                  <b>Nothing here does that yet</b>
                  <p className="appsp-note">Your agent can make it from the words you typed.</p>
                  <button className="appsp-bt go" onClick={() => askNewApp(q.trim())}>
                    Have it made
                  </button>
                </div>
              )}
              <button
                className="appsp-bt quiet appsp-own"
                data-testid="make-own"
                onClick={() => askNewApp(q.trim())}
              >
                Make your own…
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function Search({ q, setQ }: { q: string; setQ: (q: string) => void }): React.JSX.Element {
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
    />
  )
}
