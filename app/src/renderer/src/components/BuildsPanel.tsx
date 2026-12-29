import { useEffect, useState } from 'react'
import {
  CHANNEL_WORD,
  buildLink,
  dayWord,
  leftWord,
  stateWord,
  uncheckedWord,
  waitingWord,
  type Build,
  type BuildsPage,
  type RepoBuilds
} from '../../../shared/builds'
import './builds.css'

/**
 * What a project has out, what waits, and a release under way (shared/builds.ts). Read-only: the go
 * for a release stays a question in the chat. Only a project that ships has this page; BoardPanel asks
 * `buildsShown` and shows neither tab nor page elsewhere.
 */

const SHORT = 5

export function BuildsPanel({ page }: { page: BuildsPage }): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000)
    return () => clearInterval(t)
  }, [])
  return (
    <div className="bx" data-testid="builds-panel">
      {!page.checked && <p className="bx-stale">{uncheckedWord(page, now)}</p>}
      {page.repos.map((r) => (
        <Repo key={r.repo} r={r} checked={page.checked} now={now} />
      ))}
    </div>
  )
}

function Sha({ sha }: { sha: string }): React.JSX.Element {
  return <span className="bx-sha">{sha.slice(0, 7)}</span>
}

function Row({ b, label, now }: { b: Build; label: string; now: number }): React.JSX.Element {
  const inside = (
    <>
      <span className="bx-channel">{label}</span>
      <span className="bx-name" title={b.note}>
        {b.title}
        {b.note && <span className="bx-note">{b.note}</span>}
      </span>
      <span className={`bx-when ${b.state === 'failed' ? 'bad' : ''}`}>
        <span className={`bx-state ${b.state}`}>{stateWord(b)} </span>
        {dayWord(b.at, now)}
      </span>
      <Sha sha={b.sha} />
    </>
  )
  const url = buildLink(b.url)
  return url ? (
    <a className="bx-row" href={url} target="_blank" rel="noreferrer" title="Open its page">
      {inside}
    </a>
  ) : (
    <div className="bx-row">{inside}</div>
  )
}

function Repo({
  r,
  checked,
  now
}: {
  r: RepoBuilds
  checked: boolean
  now: number
}): React.JSX.Element {
  const [all, setAll] = useState(false)
  const [past, setPast] = useState(false)
  const shown = all ? r.waiting : r.waiting.slice(0, SHORT)
  const hidden = r.waitingTotal - shown.length
  const outIds = new Set(r.out.map((b) => b.id))
  const earlier = r.past.filter((b) => !outIds.has(b.id) && b.id !== r.failed?.id)
  return (
    <section className="bx-repo" data-testid={`builds-${r.repo}`}>
      <header className="bx-head">
        <h3>{r.label}</h3>
        {r.label !== r.repo && <span>{r.repo}</span>}
      </header>

      {r.out.map((b) => (
        <Row key={b.id} b={b} label={CHANNEL_WORD[b.channel]} now={now} />
      ))}

      {r.running && (
        <div className="bx-run" data-testid="builds-running">
          <div className="bx-run-head">
            <i className="bx-dot now" />
            <b>{r.running.title}</b>
            <span>
              {r.running.out
                ? 'is out, finishing up · '
                : r.running.queued
                  ? ''
                  : 'is being built · '}
              {leftWord(r.running, now)}
            </span>
            {buildLink(r.running.url) && (
              <a href={buildLink(r.running.url)} target="_blank" rel="noreferrer">
                Open
              </a>
            )}
          </div>
          {r.running.steps.length > 0 && (
            <ol className="bx-steps">
              {r.running.steps.map((s, i) => (
                <li key={`${i}${s.name}`} className={s.state}>
                  <i className={`bx-dot ${s.state}`} />
                  {s.name}
                </li>
              ))}
            </ol>
          )}
          {r.running.changes > 0 && (
            <p>
              {r.running.changes} new {r.running.changes === 1 ? 'change' : 'changes'} in it
            </p>
          )}
        </div>
      )}

      {r.failed && (
        <div className="bx-run failed" data-testid="builds-failed">
          <div className="bx-run-head">
            <i className="bx-dot failed" />
            <b>{r.failed.title}</b>
            <span>
              failed {dayWord(r.failed.at, now)}
              {r.failed.step ? ` at “${r.failed.step}”` : ''}
            </span>
            {buildLink(r.failed.url) && (
              <a href={buildLink(r.failed.url)} target="_blank" rel="noreferrer">
                See why
              </a>
            )}
          </div>
        </div>
      )}

      <p className={`bx-label ${r.waitingTotal ? 'some' : ''}`}>{waitingWord(r, checked)}</p>
      {shown.length > 0 && (
        <ul className="bx-changes">
          {shown.map((c) => (
            <li key={c.sha}>
              <span title={c.title}>{c.title}</span>
              <Sha sha={c.sha} />
            </li>
          ))}
        </ul>
      )}
      {(hidden > 0 || all) && r.waitingTotal > SHORT && (
        <button className="bx-more" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${Math.min(hidden, r.waiting.length - SHORT)} more`}
        </button>
      )}
      {all && hidden > 0 && <p className="bx-label">and {hidden} older ones</p>}

      {earlier.length > 0 && (
        <button className="bx-more" aria-expanded={past} onClick={() => setPast(!past)}>
          {past ? 'Hide earlier builds' : 'Earlier builds'}
        </button>
      )}
      {past &&
        earlier.map((b) => <Row key={b.id} b={b} label={CHANNEL_WORD[b.channel]} now={now} />)}
    </section>
  )
}
