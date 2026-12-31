import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { APP_TOUCHES, CATALOG, OFFERED, type AppUse, type CatalogApp } from '../../../shared/app-catalog'
import { APP_FILE_EXT } from '../../../shared/user-app-package'
import type { UserApp } from '../../../shared/user-apps'
import {
  appMenu,
  askNewApp,
  askSend,
  getOurApp,
  openApp,
  openAppFile,
  refreshApps,
  setAppsView,
  useUserApps
} from '../lib/user-apps'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { useStore } from '../state'
import { agentLine, useNow } from './AppAgent'
import { AppName } from './AppName'
import { AppTile } from './AppTile'
import type { Tile } from './app-icons'
import { appPicture } from './app-pictures'

import { scheduleWords } from '../../../shared/app-schedule'
import { BUILTIN_APPS, orderedApps } from '../../../shared/strip-apps'
import { setAppAdded, useStripApps } from '../lib/strip-apps'
import { BuiltinAppIcon } from './BuiltinAppIcon'

const madeBy = (a: UserApp): string =>
  a.origin === 'ours'
    ? 'From Superagent'
    : a.origin === 'received'
      ? 'From someone else'
      : 'Made by you'

/** What an app may use, in the words of a shop's label. */
const USES: Record<AppUse, [string, string]> = {
  web: ['The web', 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0ZM2 8h12M8 2c-4 4-4 8 0 12M8 2c4 4 4 8 0 12'],
  files: ['Files you give it', 'M4 1.5h5L12.5 5v9.5h-8.5zM9 1.5V5h3.5'],
  projects: ['Projects you choose', 'M1.5 4V3a1 1 0 0 1 1-1H6l1.5 2h6a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z'],
  mail: ['Your mail', 'M1.5 3.5h13v9h-13zM2 4l6 5 6-5'],
  microphone: ['The microphone', 'M8 1.5a2 2 0 0 1 2 2v4a2 2 0 0 1-4 0v-4a2 2 0 0 1 2-2ZM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5']
}

/** Of an app that was removed. Taking it away switched its own work off, and only the person switches that on. */
const keptWords = (a: UserApp): string =>
  `What you had is kept.${a.own ? ' Working by itself stays off until you switch it on.' : ''}`

/**
 * Agents, as a store: ours, each with Get, and Open once the person has it; its own page with a big picture;
 * and the person's own, on top once they had some. The box searches both, or becomes a wish. What we offer, its order and what
 * stands first come from the catalog alone (shared/app-catalog.ts).
 */
export function AppsPage(): React.JSX.Element {
  const view = useUserApps((s) => s.view)
  const apps = useUserApps((s) => s.apps)
  const setOverlay = useStore((s) => s.setOverlay)
  const modal = useUserApps((s) => s.asking || !!s.send || !!s.received || !!s.ownTime)
  const asks = useStore((s) => s.guardrailAsks)
  const now = useNow()
  const [q, setQ] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [getting, setGetting] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const membership = useStripApps()
  const ordered = orderedApps(membership, apps)
  const active = ordered.flatMap((a) => (a.kind === 'own' ? [a.app] : []))
  // Who has some finds them first. Settled once, when the list is known (after a restart the page is there before it):
  // Get must not move the list under the pointer.
  const loaded = useUserApps((s) => s.loaded)
  const unread = useUserApps((s) => s.failed && !s.loaded)
  const [mineFirst, setMineFirst] = useState<boolean | null>(loaded ? active.length > 0 : null)
  if (loaded && mineFirst === null) setMineFirst(active.length > 0)
  // The new tile may begin a row above the shop: the page scrolls along, so the button stays where it was pressed.
  const pressed = useRef<{ button: HTMLElement; top: number; until: number } | null>(null)
  useLayoutEffect(() => {
    const p = pressed.current
    if (!p) return
    if (Date.now() > p.until || !p.button.isConnected) return void (pressed.current = null)
    const box = p.button.closest('.appsp-scroll')
    if (box) box.scrollTop += p.button.getBoundingClientRect().top - p.top
  })
  // Whatever the person does next (wheel, a key, the scrollbar) is theirs: the page no longer holds on.
  useEffect(() => {
    const go = (): void => void (pressed.current = null)
    const ways = ['wheel', 'keydown', 'pointerdown'] as const
    for (const w of ways) window.addEventListener(w, go, true)
    return () => ways.forEach((w) => window.removeEventListener(w, go, true))
  }, [])
  const addedTools = ordered.flatMap((a) => (a.kind === 'builtin' ? [a.app] : []))
  useEscapeClose(() => (view.item ? setAppsView({ item: null }) : setOverlay(null)), !modal)

  const added = (c: CatalogApp): UserApp | undefined => apps.find((a) => a.catalogId === c.id)
  const found = (name: string, line: string): boolean =>
    `${name} ${line}`.toLowerCase().includes(q.trim().toLowerCase())
  const mineFound = active.filter((a) =>
    found(a.name, CATALOG.find((c) => c.id === a.catalogId)?.line ?? '')
  )
  const ours = OFFERED.filter((c) => found(c.name, c.line))
  const builtins = BUILTIN_APPS.filter((b) => found(b.name, b.line))
  // One of ours that was removed has its Get above; that brings it back with what was in it.
  const inShop = (a: UserApp): boolean => a.origin === 'ours' && OFFERED.some((c) => c.id === a.catalogId)
  const removed = apps.filter((a) => membership.removed.includes(a.id) && !inShop(a) && found(a.name, ''))

  const row = (
    key: string,
    tile: Tile,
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
  /** Get adds it, and brings a removed one back as it was. Then the same button opens it. */
  const get = async (c: CatalogApp, button: HTMLElement): Promise<void> => {
    if (getting) return
    pressed.current = { button, top: button.getBoundingClientRect().top, until: Date.now() + 3000 }
    const have = added(c)
    if (have) return setAppAdded(have.id, true)
    setFailed(null)
    setGetting(c.id)
    const id = await getOurApp(c.id)
    setGetting(null)
    if (!id) setFailed(c.id)
  }
  const getButton = (c: CatalogApp): React.JSX.Element => {
    const mine = added(c)
    const has = mine && !membership.removed.includes(mine.id)
    return has ? (
      <button className="appsp-get has" aria-label={`Open ${c.name}`} onClick={() => openApp(mine.id)}>
        Open
      </button>
    ) : (
      <button className="appsp-get" aria-label={`Get ${c.name}`} disabled={getting === c.id} onClick={(e) => void get(c, e.currentTarget)}>
        {getting === c.id ? 'Adding…' : 'Get'}
      </button>
    )
  }
  const oops = (c: CatalogApp): React.ReactNode =>
    failed === c.id && (
      <p className="appsp-error" role="alert">
        It could not be added. Free some space if the disk is full, then try again.
      </p>
    )
  /** One they removed: what Get brings back, and what not. */
  const kept = (c: CatalogApp): string | undefined => {
    const mine = added(c)
    return mine && membership.removed.includes(mine.id) ? keptWords(mine) : undefined
  }
  const shopRow = (c: CatalogApp): React.JSX.Element => (
    <div key={c.id} className="appsp-item-row" data-app={c.id}>
      <button className="appsp-open" title={`About ${c.name}`} onClick={() => setAppsView({ item: c.id })}>
        <AppTile app={c} size={52} />
        <span>
          <b>{c.name}</b>
          <small>{c.line}</small>
          {kept(c) && <small>{kept(c)}</small>}
        </span>
      </button>
      {getButton(c)}
      {oops(c)}
    </div>
  )
  /** The first of them, large, with its picture. */
  const lead = (c: CatalogApp): React.JSX.Element => (
    <div key={c.id} className="appsp-lead" data-app={c.id}>
      <button className="appsp-lead-pic" aria-label={`About ${c.name}`} onClick={() => setAppsView({ item: c.id })}>
        {picture(c)}
      </button>
      <div className="appsp-lead-foot">
        <button className="appsp-open" onClick={() => setAppsView({ item: c.id })}>
          <AppTile app={c} size={52} />
          <span>
            <b>{c.name}</b>
            <small>{c.line}</small>
          </span>
        </button>
        {getButton(c)}
      </div>
      {kept(c) && <p className="appsp-kept">{kept(c)}</p>}
      {oops(c)}
    </div>
  )
  const picture = (c: CatalogApp): React.ReactNode => {
    const p = appPicture(c.id)
    return (
      p && (
        <picture className="appsp-pic">
          <img className="light" src={p.light} alt={`${c.name} with example entries`} />
          <img className="dark" src={p.dark} alt="" />
        </picture>
      )
    )
  }
  const state = (a: UserApp): React.JSX.Element =>
    asks.some((x) => x.sessionId === a.chatId) ? (
      <small className="warn">Needs you</small>
    ) : a.unsaved ? (
      <small className="warn">Not saved</small>
    ) : a.agent ? (
      agentState(a)
    ) : (
      <small>{a.working ? (a.empty ? 'Being built…' : 'Being changed…') : madeBy(a)}</small>
    )
  const agentState = (a: UserApp): React.JSX.Element => {
    const l = agentLine(a, now)
    if (l.kind === 'needs') return <small className="warn">Needs you</small>
    return (
      <small className={l.kind} title={l.when ? `${l.text} (${l.when})` : undefined}>
        {l.kind === 'now' && <i className="uapp-dot" aria-hidden="true" />}
        {l.text}
      </small>
    )
  }
  // Removing keeps what is in the app; the shop, or Ready to add, brings it back as it was.
  const menu = (a: UserApp, x: number, y: number): void => appMenu(a, x, y, () => setRenaming(a.id), () => {
    // Its tile goes, and with it the place the keyboard was: on to the one beside it.
    const tile = document.querySelector(`.appsp-mine[data-app-id="${a.id}"]`)
    const next = (tile?.nextElementSibling ?? tile?.previousElementSibling)?.querySelector<HTMLElement>('.appsp-tile')
    setAppAdded(a.id, false)
    requestAnimationFrame(() => (next ?? document.querySelector<HTMLElement>('.appsp-search'))?.focus())
  })
  const own = (a: UserApp): React.JSX.Element => (
    <div
      key={a.id}
      className="appsp-mine"
      data-app-id={a.id}
      onContextMenu={(e) => {
        e.preventDefault()
        menu(a, e.clientX, e.clientY)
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
            <span className="appsp-name">
              <b>{a.name}</b>
              {a.own?.on && (
                <i className="own" title={`By itself: ${scheduleWords(a.own.when)}`}>
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                    <path d="M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8ZM8 4.8V8l2.2 1.4" />
                  </svg>
                  <span className="visually-hidden">By itself: {scheduleWords(a.own.when)}</span>
                </i>
              )}
            </span>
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
          menu(a, r.left, r.bottom + 4)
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
    if (!q.trim() || mineFirst === null) return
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
            From Superagent. Opens beside your chat in a project. Taking it off this page and the bar
            keeps all its content. Commands and agents can still open it when needed.
          </p>
        </>
      )
    const tile = c ?? mine
    if (!tile) return <p className="appsp-note">That agent is gone.</p>
    const name = mine?.name ?? c!.name
    const away = !!mine && membership.removed.includes(mine.id)
    return (
      <>
        <div className="appsp-head big">
          <AppTile app={tile} size={84} />
          <div>
            <h1>{name}</h1>
            <p>{c?.line ?? (mine ? madeBy(mine) : '')}</p>
            {mine && away && <p>{keptWords(mine)}</p>}
          </div>
          {mine && !away && (
            <button className="appsp-bt quiet" aria-label={`Remove ${name}`} title="Takes it out of your agents. What is in it is kept." onClick={() => setAppAdded(mine.id, false)}>
              Remove
            </button>
          )}
          {mine && !c?.self && (
            <button className="appsp-bt" onClick={() => askSend(mine.id)}>
              Send to someone…
            </button>
          )}
          {c && !c.retired ? (
            getButton(c)
          ) : mine && away ? (
            <button className="appsp-get" onClick={() => setAppAdded(mine.id, true)}>
              Add
            </button>
          ) : (
            mine && (
              <button className="appsp-get has" onClick={() => openApp(mine.id)}>
                Open
              </button>
            )
          )}
        </div>
        {c && oops(c)}
        {c?.agent && (
          <dl className="appsp-three">
            <div>
              <dt>Needs</dt>
              <dd>{c.agent.uses.map((u) => USES[u][0]).join(', ').replace(/, (\w)/g, (_, x: string) => `, ${x.toLowerCase()}`) || 'Only what you type'}</dd>
            </div>
            {c.agent.never && (
              <div>
                <dt>Promise</dt>
                <dd>{c.agent.never}</dd>
              </div>
            )}
            <div>
              <dt>Kept</dt>
              <dd>{c.kept ?? 'On this Mac. Your agent reads what you give it.'}</dd>
            </div>
          </dl>
        )}
        {c && <div className="appsp-shot">{picture(c)}</div>}
        <div className="appsp-facts">
          {c?.agent && (
            <section>
              <h2>What it does</h2>
              <ul>
                {c.agent.does.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
              {c.agent.own && (
                <p>
                  {`It can also work by itself, for example ${scheduleWords(c.agent.own.when).replace(/^(On|Every|Workdays)\b/, (x) => x.toLowerCase())}. That is off until you switch it on.`}
                </p>
              )}
            </section>
          )}
          <section>
            <h2>What it may use</h2>
            {c?.agent ? (
              <>
                <div className="appsp-uses">
                  {c.agent.uses.map((u) => (
                    <span key={u}>
                      <svg viewBox="0 0 16 16" aria-hidden="true">
                        <path d={USES[u][1]} />
                      </svg>
                      {USES[u][0]}
                    </span>
                  ))}
                </div>
                <p>{c.agent.reads}</p>
                <p>
                  {c.runs ?? (c.self
                    ? 'What reads for it is started without tools, and its answer is thrown away if it uses one. Every send asks you first, whatever your permission setting.'
                    : c.agent!.only
                      ? 'It works with Claude only for now, and these limits hold whatever your permission setting is.'
                      : 'Its agent works with your current permission setting, like any chat.')}
                </p>
              </>
            ) : (
              <p>{APP_TOUCHES}</p>
            )}
          </section>
          <section>
            <h2>Good to know</h2>
            {c?.agent?.know?.map((k) => <p key={k}>{k}</p>)}
            <p>
              {c
                ? 'Made by Superagent. New versions come with Superagent’s own updates.'
                : mine && `${madeBy(mine)}.`}
              {mine?.origin === 'received' &&
                ' Superagent has not checked it. It can touch only its own files.'}
            </p>
            {!c?.self && <p>To change the agent itself, say so in the chat beside its page. It can read what you keep there.</p>}
          </section>
        </div>
      </>
    )
  }

  const [top, ...rest] = q.trim() ? [undefined, ...ours] : ours
  const shop = ours.length > 0 && (
    <section aria-label="Agent store">
      {top && lead(top)}
      <div className="appsp-shop">{rest.map((c) => c && shopRow(c))}</div>
    </section>
  )

  const yours = (!q.trim() || mineFound.length > 0) && (
    <section aria-label="Your agents">
      <h2>Your agents</h2>
      {!active.length && (
        <p className="appsp-note">
          None yet. Get one, or create your own by saying what it should do.
        </p>
      )}
      <div className="appsp-tiles">{mineFound.map(own)}</div>
    </section>
  )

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
            ‹ Agents
          </button>
        ) : (
          <b>Agents</b>
        )}
        <span className="appsp-space" />
        <button className="appsp-bt" onClick={() => void openAppFile()}>
          Add from a file…
        </button>
        <button className="appsp-bt go" data-testid="make-own" onClick={() => askNewApp(q.trim())}>
          Create your own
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
              <h1 className="appsp-hero">Agents that do the work</h1>
              <p className="appsp-sub">This is the agent store. Get one, give it the job, and it starts at once.</p>
              <Search q={q} setQ={setQ} enter={enter} />
              {unread && <NotLoaded />}
              {/* Until it is known what they have, nothing: it would be pushed down. */}
              {mineFirst !== null && (
                <>
                  {mineFirst && yours}
                  {shop}
                  {!mineFirst && yours}
                  {addedTools.some((b) => found(b.name, b.line)) && (
                    <section aria-label="Tools from Superagent">
                      <h2>Tools from Superagent</h2>
                      <div className="appsp-grid">
                        {addedTools.filter((b) => found(b.name, b.line)).map(builtinRow)}
                      </div>
                    </section>
                  )}
                  {(removed.length > 0 || builtins.some((b) => !membership.builtins.includes(b.id))) && (
                  <section aria-label="Ready to add">
                    <h2>Ready to add</h2>
                    {removed.length > 0 && (
                      <div className="appsp-grid">
                        {removed.map((a) =>
                          row(
                            a.id,
                            a,
                            a.name,
                            keptWords(a),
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
                  </section>
                  )}
                  {!mineFound.length && !ours.length && !builtins.length && !removed.length && (
                    <div className="appsp-none">
                      <b>No agent for that yet</b>
                      <p className="appsp-note">Yours can be. It is built from the words you typed.</p>
                      <button className="appsp-bt go" onClick={() => askNewApp(q.trim())}>
                        Create it
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** Not "None yet": they may have some. Nothing else is offered either, as what they have already is not known. */
function NotLoaded(): React.JSX.Element {
  const [trying, setTrying] = useState(false)
  const again = async (): Promise<void> => {
    if (trying) return
    setTrying(true)
    await refreshApps()
    setTrying(false)
    // The button is gone then: the keyboard goes on in the search box.
    if (useUserApps.getState().loaded) document.querySelector<HTMLElement>('.appsp-search')?.focus()
  }
  return (
    <div className="appsp-none" role="alert">
      <b>Your agents could not be loaded</b>
      <p className="appsp-note">Their list could not be read just now.</p>
      <button className="appsp-bt go" aria-disabled={trying} onClick={() => void again()}>
        {trying ? 'Trying…' : 'Try again'}
      </button>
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
      aria-label="Search agents, or say what you need"
      placeholder="What do you need done?"
      value={q}
      onChange={(e) => setQ(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && enter()}
    />
  )
}
