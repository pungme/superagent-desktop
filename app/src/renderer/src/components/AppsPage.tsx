import { useEffect, useRef, useState } from 'react'
import { APP_TOUCHES, CATALOG, OFFERED, type CatalogApp } from '../../../shared/app-catalog'
import { APP_FILE_EXT } from '../../../shared/user-app-package'
import type { UserApp } from '../../../shared/user-apps'
import {
  addOurApp,
  appMenu,
  askNewApp,
  askSend,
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

import { BUILTIN_APPS, orderedApps } from '../../../shared/strip-apps'
import { setAppAdded, useStripApps } from '../lib/strip-apps'
import { BuiltinAppIcon } from './BuiltinAppIcon'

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
  const membership = useStripApps()
  const ordered = orderedApps(membership, apps)
  const active = ordered.flatMap((a) => (a.kind === 'own' ? [a.app] : []))
  const addedTools = ordered.flatMap((a) => (a.kind === 'builtin' ? [a.app] : []))
  useEscapeClose(() => (view.item ? setAppsView({ item: null }) : setOverlay(null)), !modal)

  const added = (c: CatalogApp): UserApp | undefined => apps.find((a) => a.catalogId === c.id)
  const found = (name: string, line: string): boolean =>
    `${name} ${line}`.toLowerCase().includes(q.trim().toLowerCase())
  const mineFound = active.filter((a) =>
    found(a.name, CATALOG.find((c) => c.id === a.catalogId)?.line ?? '')
  )
  // An added one is above, among the person's own.
  const ours = OFFERED.filter((c) => !added(c) && found(c.name, c.line))
  const builtins = BUILTIN_APPS.filter((b) => found(b.name, b.line))
  const removed = apps.filter((a) => membership.removed.includes(a.id) && found(a.name, ''))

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
        className="appsp-bt quiet"
        aria-label={`Remove ${a.name}`}
        onClick={() => setAppAdded(a.id, false)}
      >
        Remove
      </button>
      <button
        className="appsp-more"
        aria-label={`More for ${a.name}`}
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          appMenu(a, r.left, r.bottom + 4, () => setRenaming(a.id))
        }}
      >
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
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
    else if (builtins[0]) setAppsView({ item: builtins[0].id })
    else askNewApp(q.trim())
  }
  const builtinButton = (id: string, name: string): React.JSX.Element => {
    const on = membership.builtins.includes(id)
    return (
      <button
        className="appsp-bt"
        aria-label={`${on ? 'Remove' : 'Add'} ${name}`}
        onClick={() => setAppAdded(id, !on, true)}
      >
        {on ? 'Remove' : 'Add'}
      </button>
    )
  }
  const builtinRow = (b: (typeof BUILTIN_APPS)[number]): React.JSX.Element => (
    <div key={b.id} className="appsp-row" data-builtin={b.id}>
      <button className="appsp-open" onClick={() => setAppsView({ item: b.id })}>
        <BuiltinAppIcon id={b.id} size={26} />
        <span>
          <b>{b.name}</b>
          <small>{b.line}</small>
        </span>
      </button>
      {builtinButton(b.id, b.name)}
    </div>
  )

  const item = (key: string): React.JSX.Element => {
    const c = CATALOG.find((x) => x.id === key)
    const mine = apps.find((a) => a.id === key) ?? (c ? added(c) : undefined)
    const builtin = BUILTIN_APPS.find((b) => b.id === key)
    if (builtin)
      return (
        <>
          <div className="appsp-head">
            <BuiltinAppIcon id={builtin.id} size={38} />
            <div>
              <h1>{builtin.name}</h1>
              <p>{builtin.line}</p>
            </div>
            {builtinButton(builtin.id, builtin.name)}
          </div>
          <p className="appsp-note">
            From Superagent. Opens beside your chat in a project. Removing it from Your apps and the
            bar keeps all its content. Commands and agents can still open it when needed.
          </p>
        </>
      )
    const tile = c ?? mine
    if (!tile) return <p className="appsp-note">That app is gone.</p>
    const name = mine?.name ?? c!.name
    const picture = c && APP_PICTURES[c.id]
    return (
      <>
        <div className="appsp-head">
          <AppTile app={tile} size={56} />
          <div>
            <h1>{name}</h1>
            <p>{c?.line ?? (mine ? madeBy(mine) : '')}</p>
          </div>
          {mine ? (
            <>
              <button
                className="appsp-bt quiet"
                onClick={() => setAppAdded(mine.id, membership.removed.includes(mine.id))}
              >
                {membership.removed.includes(mine.id) ? 'Add' : 'Remove'}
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
            <dd>{APP_TOUCHES}</dd>
            <dt>Where you find it</dt>
            <dd>On this page and in the bar beside your chat. ⌘K can open it from anywhere.</dd>
            <dt>Made by</dt>
            <dd>
              {c
                ? 'Superagent. New versions come with Superagent’s own updates.'
                : mine && madeBy(mine)}
              {mine?.origin === 'received' &&
                '. Superagent has not checked it. Its agent can touch only this app’s own files.'}
            </dd>
            <dt>Make it yours</dt>
            <dd>
              Write what to change in the chat beside it. That agent can then read what you keep in
              it.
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
              <section aria-label="Your apps">
                <h2>Your apps</h2>
                {!active.length && !membership.builtins.length && (
                  <p className="appsp-note">
                    None yet. Create one by saying what you want, or add a ready one below.
                  </p>
                )}
                <div className="appsp-tiles">{mineFound.map(own)}</div>
                {addedTools.some((b) => found(b.name, b.line)) && (
                  <>
                    <h3>Tools from Superagent</h3>
                    <div className="appsp-grid">
                      {addedTools.filter((b) => found(b.name, b.line)).map(builtinRow)}
                    </div>
                  </>
                )}
              </section>
              <section aria-label="Ready to add">
                <h2>Ready to add</h2>
                {removed.length > 0 && (
                  <div className="appsp-grid">
                    {removed.map((a) =>
                      row(
                        a.id,
                        a,
                        a.name,
                        'Your saved content is kept',
                        <button
                          className="appsp-bt"
                          aria-label={`Add ${a.name}`}
                          onClick={() => setAppAdded(a.id, true)}
                        >
                          Add
                        </button>
                      )
                    )}
                  </div>
                )}
                {builtins.some((b) => !membership.builtins.includes(b.id)) && <h3>Tools from Superagent</h3>}
                <div className="appsp-grid">
                  {builtins.filter((b) => !membership.builtins.includes(b.id)).map(builtinRow)}
                </div>
                {ours.length > 0 && <h3>Apps you can make your own</h3>}
                <div className="appsp-grid">
                  {ours.map((c) => row(c.id, c, c.name, c.line, addButton(c)))}
                </div>
              </section>
              {!mineFound.length && !ours.length && !builtins.length && !removed.length && (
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
