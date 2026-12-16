import type { ConductorSession } from '../../../shared/conductor'
import { withoutWaitKind } from '../../../shared/conductor-state'
import { freedLine } from '../../../shared/agent-leftovers'
import { sameText, since, slotWords, type AgentDetails } from '../../../shared/agent-card'
import { stepLabel } from '../dot/dot-state'
import { when } from '../lib/relative-time'
import './card-details.css'

const clock = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })

/**
 * What an expanded card adds, never a copy of the card: the last report whole (scrolls when long),
 * the recent steps with times, what it waits on and since when (with Run now), live background
 * work, the branch's commits not on main, and the latest instruction it received, folded.
 */
export function CardDetails({
  s,
  d,
  what,
  shown
}: {
  s: ConductorSession
  d: AgentDetails | null | undefined
  /** The line the card already shows: never repeated here. */
  shown: string
  /** Its background work in the words of its pills, when its chat is mounted. */
  what: string[]
  now?: number
}): React.JSX.Element {
  const waitingSlot = s.slot?.state === 'waiting' ? s.slot : undefined
  const waitWhy = !waitingSlot && s.state === 'waiting' && s.stateWhy ? withoutWaitKind(s.stateWhy) : ''
  const bg = Math.max(what.length, d?.background ?? 0)
  const commits = d?.commits ?? []
  const steps = (d?.steps ?? []).filter((st) => st.tool || !sameText(st.text, shown))
  return (
    <div className="cx" data-testid="conductor-details" onClick={(e) => e.stopPropagation()}>
      {(waitingSlot || waitWhy) && (
        <section className="cx-sec cx-wait" data-testid="conductor-details-wait">
          <h4>Waiting on</h4>
          <p>
            {waitingSlot
              ? slotWords(waitingSlot)
              : `${waitWhy[0].toUpperCase()}${waitWhy.slice(1)} · ${since(s.updatedAt)}`}
            {waitingSlot && (
              <button
                className="cx-run"
                data-testid="conductor-details-run-now"
                title="Let this one run now, over the limit"
                onClick={() => void window.cove.governorSkip(s.chatId)}
              >
                Run now
              </button>
            )}
          </p>
        </section>
      )}
      {d === undefined ? (
        <p className="cx-loading">Reading its chat…</p>
      ) : (
        <>
          {d?.report && (
            <section className="cx-sec" data-testid="conductor-details-report">
              <h4>
                Last report <span>· {when(d.report.at)}</span>
              </h4>
              <div className="cx-report">{d.report.text}</div>
            </section>
          )}
          {steps.length > 0 && (
            <section className="cx-sec" data-testid="conductor-details-steps">
              <h4>Recent steps</h4>
              <ol className="cx-steps">
                {steps.map((st, i) => (
                  <li key={i} className={st.tool ? 'tool' : 'line'}>
                    <time>{clock(st.at)}</time>
                    <span>{st.tool ? stepLabel(st.tool, st.text) : st.text}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}
      {bg > 0 && (
        <section className="cx-sec" data-testid="conductor-details-background">
          <h4>Running in the background</h4>
          <ul className="cx-list">
            {what.length > 0
              ? what.map((w) => <li key={w}>{w}</li>)
              : [<li key="n">{bg === 1 ? '1 job' : `${bg} jobs`}</li>]}
          </ul>
        </section>
      )}
      {s.branch && (
        <section className="cx-sec" data-testid="conductor-details-branch">
          <h4>
            Branch <span>· {s.branch}</span>
          </h4>
          {commits.length > 0 ? (
            <ul className="cx-list cx-commits">
              {commits.map((c) => (
                <li key={c.sha}>
                  <code>{c.sha}</code> {c.subject}
                </li>
              ))}
              {(s.unmerged ?? 0) > commits.length && (
                <li className="cx-more">+{(s.unmerged ?? 0) - commits.length} more not on main</li>
              )}
            </ul>
          ) : (
            <p className="cx-quiet">
              {s.unmerged ? `${s.unmerged} commits not on main` : 'Everything is on main'}
              {s.files?.length
                ? ` · ${s.files.length} ${s.files.length === 1 ? 'file' : 'files'} changed`
                : ''}
            </p>
          )}
        </section>
      )}
      {freedLine(d?.freed) && (
        <p className="cx-quiet" data-testid="conductor-details-freed">
          {freedLine(d?.freed)}
        </p>
      )}
      {d?.instruction && (
        <details className="cx-sec cx-instr" data-testid="conductor-details-instruction">
          <summary>
            {d.instruction.notice ? 'Latest note from Superagent' : 'Latest instruction'}{' '}
            <span>· {when(d.instruction.at)}</span>
          </summary>
          <div className="cx-report">{d.instruction.text}</div>
        </details>
      )}
    </div>
  )
}
