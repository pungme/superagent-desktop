import { useEffect, useState } from 'react'
import { settingMark } from '../lib/settings-index'
import type { Account } from '../../../preload'
import { fmtTokens } from '../lib/format-tokens'
import { AccountUsage } from './AccountUsage'
import { finishBreakdown, type FinishTally } from '../../../shared/finished-work'
import { fmtSpan } from '../../../shared/stats-extra'
import { PROVIDER_LABEL, type AgentProvider } from '../../../shared/agent-provider'
import { StatHead, StatIcon, useStatProject, type StatGlyph } from './StatsIcons'

interface Conductor {
  needed: {
    count: number
    answered: number
    medianWaitMs: number
    longestWaitMs: number
    within15: number
    byProject: { id?: string; name: string; n: number }[]
  }
  agentTime: {
    hours: number
    n: number
    medianToDoneMs: number
    longestToDoneMs: number
    byProject: { id?: string; name: string; hours: number }[]
  }
  perFinished: { n: number; tokensPer: number; medianTurns: number }
  finishedPerDay: { day: string; n: number }[]
  summary: string
}

/** A row of figures in the "All time" style: a number over its words, its glyph beside them. */
function Figures({
  items,
  tone
}: {
  items: (readonly [string, string, StatGlyph])[]
  tone: 'amber' | 'blue' | 'green'
}): React.JSX.Element {
  return (
    <div className={`settings-stats-totals stats-figures ${tone}`}>
      {items.map(([n, l, icon]) => (
        <div key={l}>
          <span className="stats-fig-icon">
            <StatIcon name={icon} size={13} />
          </span>
          <b>{n}</b>
          <span>{l}</span>
        </div>
      ))}
    </div>
  )
}

interface Dash {
  turnsToday: number
  tasksToday: number
  finished: { today: FinishTally; week: FinishTally; best: { date: string; total: number } | null }
  finishedByProject: { id?: string; name: string; n: number }[]
  conductor: Conductor | null
  streak: number
  longestStreak: number
  spark: { day: string; date: string; turns: number; tokens: number }[]
  attention: { id?: string; name: string; turns: number }[]
  attentionAll: { id?: string; name: string; turns: number }[]
  hours: number[]
  busiestDay: { date: string; turns: number } | null
  avgTurns30: number
  activeDays30: number
  firstTs: number | null
  tokens: { today: number; week: number; month: number }
  tokensFresh: {
    today: number
    week: number
    month: number
    share: number | null
    since: number | null
  }
  trends: { turnsWeek: number; turnsPrevWeek: number; tokensWeek: number; tokensPrevWeek: number }
  weekdayAvg: number[]
  tokensByProject: { id?: string; name: string; tokens: number }[]
  avgMsgsPerChat: number
  totals: {
    turns: number
    tasks: number
    chats: number
    projects: number
    messages: number
    tokens: number
  }
}

/**
 * What "tokens processed" is. Each request re-sends the whole conversation (read back from cache), and a
 * turn makes one request per tool call, so the count runs into billions while what agents actually wrote
 * and read for the first time is a few percent of it. Once turns record the new part, its share and size
 * are shown, measured, from the day they started.
 */
function TokenNote({ fresh }: { fresh: Dash['tokensFresh'] }): React.JSX.Element {
  if (fresh.share === null)
    return (
      <p className="dash-tok-note">
        Counts every token each request carried. Most of it is the conversation re-read from cache
        at every step, so it runs into billions; what agents wrote and read for the first time is
        far smaller.
      </p>
    )
  const cachePct = Math.round((1 - fresh.share) * 100)
  const since =
    fresh.since && Date.now() - fresh.since < 30 * 86_400_000
      ? ` · counted since ${new Date(fresh.since).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
      : ''
  return (
    <p className="dash-tok-note">
      {cachePct}% of it is the conversation re-read from cache at every step. New tokens (fresh
      input and replies): <b>{fmtTokens(fresh.today)}</b> today · <b>{fmtTokens(fresh.week)}</b> 7
      days
      {since}
    </p>
  )
}

/** ▲ 23% / ▼ 8% / — vs the previous period; hidden when there's no baseline. */
function Trend({ cur, prev }: { cur: number; prev: number }): React.JSX.Element | null {
  if (prev === 0 && cur === 0) return null
  if (prev === 0) return <span className="dash-trend up">new</span>
  const pct = Math.round(((cur - prev) / prev) * 100)
  if (pct === 0) return <span className="dash-trend flat">—</span>
  return (
    <span className={`dash-trend ${pct > 0 ? 'up' : 'down'}`}>
      {pct > 0 ? '▲' : '▼'} {Math.abs(pct)}%
    </span>
  )
}

type AccountList = Awaited<ReturnType<typeof window.cove.accountsList>>

/** One project's row: its icon and name, a bar in its icon's colour against the longest, a number. */
function ProjectBar({
  id,
  name,
  pct,
  value,
  tone
}: {
  id?: string
  name: string
  pct: number
  value: string
  tone: string
}): React.JSX.Element {
  const { tile, barStyle } = useStatProject(id, name)
  return (
    <div className="dash-row">
      <span className="dash-row-name" title={name}>
        {tile}
        <span className="dash-row-label">{name}</span>
      </span>
      <div className="dash-row-track">
        <div
          className={`dash-row-bar ${tone} ${barStyle ? 'tinted' : ''}`}
          style={{ ...barStyle, width: `${pct}%` }}
        />
      </div>
      <span className="dash-row-n">{value}</span>
    </div>
  )
}

/** A bar list of projects. */
function Bars({
  items,
  fmt = (n) => n.toLocaleString(),
  tone = ''
}: {
  items: { id?: string; name: string; n: number }[]
  fmt?: (n: number) => string
  tone?: string
}): React.JSX.Element {
  const max = Math.max(1, ...items.map((i) => i.n))
  return (
    <>
      {items.map((a) => (
        <ProjectBar
          key={a.id ?? a.name}
          id={a.id}
          name={a.name}
          pct={(a.n / max) * 100}
          value={fmt(a.n)}
          tone={tone}
        />
      ))}
    </>
  )
}

/**
 * Settings › Statistics: what the Computer's Dashboard app used to show — all
 * local. Turns are reconstructed from the activity log and the chat
 * transcripts (main/store.ts getDashboard); plan usage is the same reading
 * Settings › Agents shows per account (main/usage.ts).
 */
export function StatisticsPanel({ onOpenAgents }: { onOpenAgents: () => void }): React.JSX.Element {
  const [dash, setDash] = useState<Dash | null>(null)
  const [failed, setFailed] = useState(false)
  const [range, setRange] = useState(14)
  /** Bumped by "Try again" — the only thing that re-runs a fetch on demand. */
  const [attempt, setAttempt] = useState(0)
  const [accounts, setAccounts] = useState<AccountList | null>(null)

  useEffect(() => {
    let live = true
    window.cove
      .eventsDashboard(range)
      .then((d) => {
        if (!live) return
        // Never let a malformed payload (e.g. a stale main process during dev)
        // throw mid-render and take the whole page down — normalize it here.
        setDash({
          turnsToday: d?.turnsToday ?? 0,
          tasksToday: d?.tasksToday ?? 0,
          finished: {
            today: d?.finished?.today ?? { total: d?.tasksToday ?? 0, agents: 0, board: 0 },
            week: d?.finished?.week ?? { total: 0, agents: 0, board: 0 },
            best: d?.finished?.best ?? null
          },
          finishedByProject: d?.finishedByProject ?? [],
          conductor: d?.conductor ?? null,
          streak: d?.streak ?? 0,
          longestStreak: d?.longestStreak ?? 0,
          spark: Array.isArray(d?.spark)
            ? d.spark.map((s) =>
                typeof s === 'number'
                  ? { day: '', date: '', turns: s, tokens: 0 }
                  : {
                      day: s?.day ?? '',
                      date: s?.date ?? '',
                      turns: s?.turns ?? 0,
                      tokens: s?.tokens ?? 0
                    }
              )
            : [],
          attention: d?.attention ?? [],
          attentionAll: d?.attentionAll ?? [],
          hours: Array.isArray(d?.hours) ? d.hours : new Array(24).fill(0),
          busiestDay: d?.busiestDay ?? null,
          avgTurns30: d?.avgTurns30 ?? 0,
          activeDays30: d?.activeDays30 ?? 0,
          firstTs: d?.firstTs ?? null,
          tokens: {
            today: d?.tokens?.today ?? 0,
            week: d?.tokens?.week ?? 0,
            month: d?.tokens?.month ?? 0
          },
          tokensFresh: {
            today: d?.tokensFresh?.today ?? 0,
            week: d?.tokensFresh?.week ?? 0,
            month: d?.tokensFresh?.month ?? 0,
            share: typeof d?.tokensFresh?.share === 'number' ? d.tokensFresh.share : null,
            since: d?.tokensFresh?.since ?? null
          },
          trends: {
            turnsWeek: d?.trends?.turnsWeek ?? 0,
            turnsPrevWeek: d?.trends?.turnsPrevWeek ?? 0,
            tokensWeek: d?.trends?.tokensWeek ?? 0,
            tokensPrevWeek: d?.trends?.tokensPrevWeek ?? 0
          },
          weekdayAvg:
            Array.isArray(d?.weekdayAvg) && d.weekdayAvg.length === 7
              ? d.weekdayAvg
              : new Array(7).fill(0),
          tokensByProject: d?.tokensByProject ?? [],
          avgMsgsPerChat: d?.avgMsgsPerChat ?? 0,
          totals: {
            turns: d?.totals?.turns ?? 0,
            tasks: d?.totals?.tasks ?? 0,
            chats: d?.totals?.chats ?? 0,
            projects: d?.totals?.projects ?? 0,
            messages: d?.totals?.messages ?? 0,
            tokens: d?.totals?.tokens ?? 0
          }
        })
        setFailed(false)
      })
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [range, attempt])

  useEffect(() => {
    const load = (): void => void window.cove.accountsList().then(setAccounts)
    load()
    void window.cove.accountsRefreshUsage().then(load)
    return window.cove.onAccountsChanged?.(load)
  }, [])

  const metered = accounts
    ? (['claude', 'codex', 'antigravity'] as AgentProvider[]).flatMap((p) =>
        (accounts[p] ?? [])
          .filter((a: Account) => a.usage && !a.needsAuth && a.usage.windows.length > 0)
          .map((a: Account) => ({ provider: p, account: a }))
      )
    : []

  if (failed) {
    return (
      <section className="settings-section settings-stats">
        <div className="settings-stats-empty">
          <p>Couldn&rsquo;t load your statistics.</p>
          <button
            className="settings-agent-btn ghost"
            onClick={() => {
              setFailed(false)
              setAttempt((n) => n + 1)
            }}
          >
            Try again
          </button>
        </div>
      </section>
    )
  }
  if (!dash) {
    return (
      <section className="settings-section settings-stats">
        <div className="settings-stats-empty">Counting…</div>
      </section>
    )
  }

  const hasTokens = dash.spark.some((s) => s.tokens > 0)
  const maxSpark = Math.max(1, ...dash.spark.map((s) => s.tokens))
  const maxHour = Math.max(1, ...dash.hours)
  const maxWeekday = Math.max(0.1, ...dash.weekdayAvg)
  const fin = dash.finished
  const tiles: { n: React.ReactNode; l: string; tip?: string }[] = [
    { n: dash.turnsToday.toLocaleString(), l: 'Turns today' },
    {
      n: (
        <>
          {dash.trends.turnsWeek.toLocaleString()}
          <Trend cur={dash.trends.turnsWeek} prev={dash.trends.turnsPrevWeek} />
        </>
      ),
      l: 'Turns in 7 days',
      tip: 'A turn is one finished reply from an agent, in any chat (Main, agents and plain chats). Seven days = today and the six before.'
    },
    {
      n: fin.today.total.toLocaleString(),
      l: `Finished today · ${fin.week.total.toLocaleString()} in 7 days`,
      tip:
        `Today: ${finishBreakdown(fin.today)}\n7 days: ${finishBreakdown(fin.week)}` +
        (fin.best ? `\nBest day: ${fin.best.total} on ${fin.best.date}` : '') +
        '\nAgents that reached Done or closed after finishing, and board items moved to Done.'
    },
    {
      n: `${dash.streak} ${dash.streak === 1 ? 'day' : 'days'}`,
      l: `Streak · best ${dash.longestStreak}`
    },
    {
      n: (
        <>
          {dash.activeDays30}
          <span className="dash-stat-sub">/30</span>
        </>
      ),
      l: 'Active days · last 30'
    },
    {
      n: (dash.busiestDay?.turns ?? 0).toLocaleString(),
      l: dash.busiestDay ? `Most turns in a day · ${dash.busiestDay.date}` : 'Most turns in a day'
    }
  ]

  return (
    <section className="settings-section settings-stats">
      <div className="settings-stats-tiles">
        {tiles.map((t) => (
          <div key={t.l} className="settings-stats-tile" title={t.tip}>
            <span className="settings-stats-n">{t.n}</span>
            <span className="settings-stats-l">{t.l}</span>
          </div>
        ))}
      </div>

      {/* Wide Settings: sections sit side by side in rows (stats-row); narrow, one column as before. */}
      <div className="stats-row stats-lead">
        {dash.conductor?.summary && (
          <div className="stats-block">
            <div className="settings-group-label">
              <StatHead icon="calendar">This week</StatHead>
            </div>
            <div className="settings-stats-card">
              <p className="settings-stats-summary">{dash.conductor.summary}</p>
            </div>
          </div>
        )}

        <div className="stats-block">
          <div
            className="settings-group-label settings-stats-label"
            {...settingMark('stats.tokens')}
          >
            <StatHead icon="chart">
              Tokens processed
              {!hasTokens && <span className="dash-note"> · counting from today</span>}
            </StatHead>
            <div className="mode-switch">
              {[7, 14, 30, 90].map((r) => (
                <button
                  key={r}
                  className={`mode-switch-btn ${range === r ? 'active' : ''}`}
                  // A click takes no focus, so a key pressed afterwards (⇧⌘4) draws no ring round it.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setRange(r)}
                >
                  {r} days
                </button>
              ))}
            </div>
          </div>
          <div className="settings-stats-card">
            <div className="dash-tok-row">
              <div>
                <b>{fmtTokens(dash.tokens.today)}</b> today
              </div>
              <div>
                <b>{fmtTokens(dash.tokens.week)}</b> 7 days
                <Trend cur={dash.trends.tokensWeek} prev={dash.trends.tokensPrevWeek} />
              </div>
              <div>
                <b>{fmtTokens(dash.tokens.month)}</b> 30 days
              </div>
              <div>
                <b>{fmtTokens(dash.totals.tokens)}</b> all time
              </div>
            </div>
            <TokenNote fresh={dash.tokensFresh} />
            <div className={`dash-spark ${range > 14 ? 'many' : ''}`}>
              {dash.spark.map((s, i) => (
                <div
                  key={i}
                  className="dash-spark-col dash-tip"
                  data-tip={`${s.date ? `${s.date} · ` : ''}${fmtTokens(s.tokens)} tokens · ${s.turns} turns`}
                >
                  <span className="dash-spark-val">
                    {s.tokens > 0 && range <= 14 ? fmtTokens(s.tokens) : ''}
                  </span>
                  <div className="dash-spark-track">
                    <div
                      className="dash-spark-bar"
                      style={{ height: `${Math.max(3, (s.tokens / maxSpark) * 100)}%` }}
                    />
                  </div>
                  <span className="dash-spark-day">{s.day}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="settings-group-label settings-stats-label" {...settingMark('stats.plan')}>
        <StatHead icon="gauge">Plan usage</StatHead>
        <button className="settings-stats-link" onClick={onOpenAgents}>
          Accounts in Agents
        </button>
      </div>
      <div className={`settings-stats-card ${metered.length > 1 ? 'stats-accounts' : ''}`}>
        {!accounts ? (
          <div className="settings-stats-empty">Reading your plans…</div>
        ) : metered.length === 0 ? (
          <div className="settings-stats-empty">
            No plan limits yet. They appear once an agent has run on a signed-in plan.
          </div>
        ) : (
          metered.map(({ provider, account }) => (
            <div key={account.id} className="settings-stats-account">
              <div className="settings-stats-account-name">
                {account.name}
                <span>{PROVIDER_LABEL[provider]}</span>
              </div>
              <AccountUsage key={account.usage!.at} usage={account.usage!} />
            </div>
          ))
        )}
      </div>

      <div className="stats-row">
        {dash.tokensByProject.length > 0 && (
          <div className="stats-block">
            <div className="settings-group-label">
              <StatHead icon="tokens">Tokens processed by project · 30 days</StatHead>
            </div>
            <div className="settings-stats-card">
              <Bars
                items={dash.tokensByProject.map((p) => ({ id: p.id, name: p.name, n: p.tokens }))}
                fmt={fmtTokens}
                tone="dash-bar-site"
              />
            </div>
          </div>
        )}

        {dash.finishedByProject.length > 0 && (
          <div className="stats-block">
            <div className="settings-group-label">
              <StatHead icon="finished">Finished by project · 7 days</StatHead>
            </div>
            <div className="settings-stats-card">
              <Bars items={dash.finishedByProject} tone="dash-bar-site" />
            </div>
          </div>
        )}
      </div>

      <div className="stats-row">
        {dash.conductor && dash.conductor.needed.count > 0 && (
          <div className="stats-block">
            <div className="settings-group-label">
              <StatHead icon="needed">You were needed · 7 days</StatHead>
            </div>
            <div className="settings-stats-card">
              <Figures
                items={[
                  [String(dash.conductor.needed.count), 'questions and permissions', 'bubble'],
                  [
                    dash.conductor.needed.answered
                      ? fmtSpan(dash.conductor.needed.medianWaitMs)
                      : '—',
                    'typical wait for you',
                    'hourglass'
                  ],
                  [
                    dash.conductor.needed.answered
                      ? fmtSpan(dash.conductor.needed.longestWaitMs)
                      : '—',
                    'longest wait',
                    'timer'
                  ],
                  [
                    dash.conductor.needed.answered ? `${dash.conductor.needed.within15}%` : '—',
                    'answered within 15 min',
                    'bolt'
                  ]
                ]}
                tone="amber"
              />
              <Bars
                items={dash.conductor.needed.byProject}
                fmt={(n) => `${n}×`}
                tone="dash-bar-alt"
              />
              <div className="dash-since">
                Questions and permissions you answered. A wait runs to your next reply.
              </div>
            </div>
          </div>
        )}

        {dash.conductor && dash.conductor.agentTime.hours > 0 && (
          <div className="stats-block">
            <div className="settings-group-label">
              <StatHead icon="clock">Agent time · 7 days</StatHead>
            </div>
            <div className="settings-stats-card">
              <Figures
                items={[
                  [
                    `${Math.round(dash.conductor.agentTime.hours).toLocaleString()} h`,
                    'of agent work',
                    'agent'
                  ],
                  [
                    dash.conductor.agentTime.n
                      ? fmtSpan(dash.conductor.agentTime.medianToDoneMs)
                      : '—',
                    'typical time to Done',
                    'timer'
                  ],
                  [
                    dash.conductor.agentTime.n
                      ? fmtSpan(dash.conductor.agentTime.longestToDoneMs)
                      : '—',
                    'longest to Done',
                    'flag'
                  ]
                ]}
                tone="blue"
              />
              <Bars
                items={dash.conductor.agentTime.byProject.map((p) => ({
                  id: p.id,
                  name: p.name,
                  n: p.hours
                }))}
                fmt={(n) => `${n < 10 ? n.toFixed(1) : Math.round(n)} h`}
                tone="dash-bar-site"
              />
              <div className="dash-since">
                Message to end of turn, in every chat. Agents run side by side, so it can exceed a
                day.
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="stats-row">
        <div className="stats-block">
          <div className="settings-group-label">
            <StatHead icon="bubble">Turns by project · 7 days</StatHead>
          </div>
          <div className="settings-stats-card">
            {dash.attention.length === 0 ? (
              <div className="settings-stats-empty">Nothing this week yet.</div>
            ) : (
              <Bars items={dash.attention.map((a) => ({ id: a.id, name: a.name, n: a.turns }))} />
            )}
          </div>
        </div>

        {dash.conductor && dash.conductor.perFinished.n > 0 && (
          <div className="stats-block">
            <div className="settings-group-label">
              <StatHead icon="flag">Per finished agent · 7 days</StatHead>
            </div>
            <div className="settings-stats-card">
              <Figures
                items={[
                  [fmtTokens(dash.conductor.perFinished.tokensPer), 'tokens processed', 'tokens'],
                  [
                    dash.conductor.perFinished.medianTurns
                      ? String(dash.conductor.perFinished.medianTurns)
                      : '—',
                    'turns to Done (typical)',
                    'loop'
                  ],
                  [String(dash.conductor.perFinished.n), 'agents finished', 'finished']
                ]}
                tone="green"
              />
              <div className="dash-spark">
                {dash.conductor.finishedPerDay.map((d, i) => {
                  const max = Math.max(1, ...dash.conductor!.finishedPerDay.map((x) => x.n))
                  return (
                    <div key={i} className="dash-spark-col">
                      <span className="dash-spark-val">{d.n || ''}</span>
                      <div className="dash-spark-track">
                        <div
                          className="dash-spark-bar"
                          style={{ height: `${Math.max(3, (d.n / max) * 100)}%` }}
                        />
                      </div>
                      <span className="dash-spark-day">{d.day}</span>
                    </div>
                  )
                })}
              </div>
              <div className="dash-since">Finished each day, agents and board items.</div>
            </div>
          </div>
        )}
      </div>

      <div className="stats-row">
        <div className="stats-block">
          <div className="settings-group-label">
            <StatHead icon="pulse">Rhythm</StatHead>
          </div>
          <div className="settings-stats-cols">
            <div className="settings-stats-card">
              <div className="settings-stats-card-title">Busiest hours · 30 days</div>
              <div className="dash-hours">
                {dash.hours.map((n, h) => (
                  <div
                    key={h}
                    className="dash-hour-wrap dash-tip"
                    data-tip={`${String(h).padStart(2, '0')}:00 · ${n} turns`}
                  >
                    <div
                      className="dash-hour-bar"
                      style={{ height: `${Math.max(6, (n / maxHour) * 100)}%` }}
                    />
                  </div>
                ))}
              </div>
              <div className="dash-hours-axis">
                <span>0</span>
                <span>6</span>
                <span>12</span>
                <span>18</span>
                <span>23</span>
              </div>
            </div>
            <div className="settings-stats-card">
              <div className="settings-stats-card-title">Average turns by weekday · 8 weeks</div>
              <div className="dash-hours dash-weekdays">
                {dash.weekdayAvg.map((n, i) => (
                  <div
                    key={i}
                    className="dash-hour-wrap dash-tip"
                    data-tip={`${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][i]} · avg ${n} turns`}
                  >
                    <div
                      className="dash-hour-bar"
                      style={{ height: `${Math.max(6, (n / maxWeekday) * 100)}%` }}
                    />
                  </div>
                ))}
              </div>
              <div className="dash-hours-axis">
                {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
                  <span key={i}>{d}</span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="stats-block stats-alltime">
        <div className="settings-group-label">
          <StatHead icon="infinity">All time</StatHead>
        </div>
        <div className="settings-stats-card">
          <div className="settings-stats-totals">
            {(
              [
                [dash.totals.turns.toLocaleString(), 'turns'],
                [dash.totals.messages.toLocaleString(), 'messages'],
                [dash.totals.tasks.toLocaleString(), 'finished'],
                [dash.totals.chats.toLocaleString(), 'chats'],
                [dash.totals.projects.toLocaleString(), 'projects'],
                [fmtTokens(dash.totals.tokens), 'tokens processed'],
                [String(dash.avgTurns30), 'turns / active day · 30 d'],
                [String(dash.avgMsgsPerChat), 'messages / chat']
              ] as const
            ).map(([n, l]) => (
              <div key={l}>
                <b>{n}</b>
                <span>{l}</span>
              </div>
            ))}
          </div>
          {dash.firstTs && (
            <div className="dash-since">
              Since{' '}
              {new Date(dash.firstTs).toLocaleDateString(undefined, {
                month: 'long',
                day: 'numeric',
                year: 'numeric'
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
