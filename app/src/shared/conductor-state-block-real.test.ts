/**
 * Opt-in replay on a real Conductor history (token audit 2026-11-30): every [Conductor state] block
 * Main received, rebuilt with today's rules, before/after sizes, and the routing facts of both
 * compared (every open agent with state, branch, hand note and ask; promises; watches; decisions;
 * the Mac's lines; the newest picture).
 *
 *   TOKEN_AUDIT_JSONL=<Main's claude transcript(s), comma-separated, read-only copies>
 *   TOKEN_AUDIT_OUT=<file.json> TOKEN_AUDIT_FROM=2026-11-29T23:00:00Z npx vitest run src/shared/conductor-state-block-real.test.ts
 */
import { describe, it, expect } from 'vitest'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { buildStateBlock, type MemoryRow, type SentState } from './conductor-state-block'

const FILES = (process.env.TOKEN_AUDIT_JSONL ?? '').split(',').filter(Boolean)
const FROM = process.env.TOKEN_AUDIT_FROM ?? '2026-11-29T23:00:00Z'
const OPEN = '[Conductor state, as of this message]\n'
const END = '[End of Conductor state]'

interface Old {
  manifest: string[]
  load: string[]
  git?: string
  todos?: { count: number; items: string[] }
  memmatch: MemoryRow[]
  promises?: string
  watches?: string
  decisions: { key: string; text: string }[]
  pictures: string[]
  index: MemoryRow[]
}

const HEADS: [string, string][] = [
  ['memmatch', 'From your saved memory, matching this message:'],
  ['promises', 'Open promises ('],
  ['watches', 'Open watches ('],
  ['decisions', 'Recent decisions and directions'],
  ['pictures', 'Pictures the person sent earlier'],
  ['index', 'Your saved memory'],
  ['todos', 'Open to-dos ('],
  ['git', 'Project git:']
]

function parseOld(block: string): Old {
  const secs: Record<string, string[]> = { top: [] }
  let cur = 'top'
  for (const line of block.split('\n')) {
    const h = HEADS.find(([, p]) => line.startsWith(p))
    if (h) {
      cur = h[0]
      secs[cur] = [line]
      if (cur === 'todos' || cur === 'git') cur = 'top'
      continue
    }
    ;(secs[cur] ??= []).push(line)
  }
  const isLoad = (l: string): boolean => /^(Mac load|Heavy now:|Leaks:)/.test(l)
  const todoLine = secs.todos?.[0]
  const todos = todoLine
    ? (() => {
        const m = todoLine.match(/^Open to-dos \((\d+)\): (.*?)( …)?$/)
        return m ? { count: Number(m[1]), items: m[2].split('; ') } : undefined
      })()
    : undefined
  const memmatch: MemoryRow[] = []
  if (secs.memmatch) {
    const body = secs.memmatch.slice(1).join('\n')
    for (const e of body.split(/\n\n(?=\[\w+\] )/)) {
      const m = e.match(/^\[(\w+)\] (.+)\n([\s\S]*)$/)
      if (m) memmatch.push({ kind: m[1], key: m[2], text: m[3], updatedAt: 0 })
    }
  }
  const index: MemoryRow[] = (secs.index ?? []).slice(1).flatMap((l) => {
    const m = l.match(/^- \[(\w+)\] (.+?): (.*)$/)
    return m ? [{ kind: m[1], key: m[2], text: m[3], updatedAt: 0 }] : []
  })
  const decisions = (secs.decisions ?? []).slice(1).flatMap((l) => {
    const m = l.match(/^- (.+?): (.*)$/)
    return m ? [{ key: m[1], text: m[2] }] : []
  })
  return {
    manifest: secs.top.filter((l) => l && !isLoad(l)),
    load: secs.top.filter(isLoad),
    git: secs.git?.[0],
    todos,
    memmatch,
    promises: secs.promises?.join('\n'),
    watches: secs.watches?.join('\n'),
    decisions,
    pictures: (secs.pictures ?? []).slice(1).filter(Boolean),
    index
  }
}

interface SessionFacts {
  title: string
  state: string
  branch: string
  hand: string
  ask: string
  check: string
  summary: string
  pictures: boolean
}

function sessionFacts(line: string): [string, SessionFacts] | null {
  if (!line.startsWith('- #')) return null
  const bits = line.slice(2).split(' · ')
  const rest = bits.slice(3)
  const pick = (p: RegExp): string => rest.find((b) => p.test(b)) ?? ''
  const other = rest.filter(
    (b) =>
      !/^(state set by|branch |touches |pictures it made|ASKS THE PERSON|may need the person)|requests piled on it/.test(
        b
      )
  )
  return [
    bits[0],
    {
      title: bits[1],
      state: bits[2],
      branch: pick(/^branch /),
      hand: pick(/^state set by/),
      ask: pick(/^ASKS THE PERSON/),
      check: pick(/^may need the person/),
      summary: other.join(' · ').replace(/ \(reported\)$/, ''),
      pictures: rest.some((b) => b.startsWith('pictures it made'))
    }
  ]
}

/** The session list with today's rules, from the old list's lines. */
function newManifest(lines: string[], seen: Map<string, string>): string {
  const out: string[] = []
  const piled: string[] = []
  const long: string[] = []
  for (const l of lines) {
    let m = l.match(/^Piled: (\S+) got (\d+) requests/)
    if (m) {
      piled.push(`${m[1]} got ${m[2]}`)
      continue
    }
    m = l.match(/^Long queue: (\S+) has (\d+) messages/)
    if (m) {
      long.push(`${m[1]} has ${m[2]} messages`)
      continue
    }
    const f = sessionFacts(l)
    if (!f) {
      out.push(l)
      continue
    }
    const [ticket, s] = f
    const done = s.state.startsWith('Done')
    const key = `${s.state}|${s.summary}`
    if (done && !s.ask && !s.check && seen.get(ticket) === key) {
      const summary = s.summary
        ? `${s.summary.slice(0, 100)}${s.summary.length > 100 ? '…' : ''} (reported)`
        : ''
      out.push(
        `- ${[ticket, s.title, s.state, s.hand, s.branch, summary].filter(Boolean).join(' · ')}`
      )
    } else out.push(l)
    if (done) seen.set(ticket, key)
  }
  if (piled.length)
    out.push(
      `Piled (requests since its last finished report; a new topic goes to a new agent, not to these): ${piled.join(', ')}.`
    )
  if (long.length)
    out.push(`Long queue (a new topic goes to a new session, not to these): ${long.join(', ')}.`)
  return out.join('\n')
}

/** What the Conductor acts on, from either block. */
function facts(block: string): Record<string, unknown> {
  const sessions: Record<string, Omit<SessionFacts, 'summary' | 'pictures'>> = {}
  const tickets = (re: RegExp): string[] =>
    block
      .split('\n')
      .filter((l) => re.test(l))
      .flatMap((l) => l.match(/#\d+/g) ?? [])
      .sort()
  for (const l of block.split('\n')) {
    const f = sessionFacts(l)
    if (f) {
      const { title, state, branch, hand, ask, check } = f[1]
      sessions[f[0]] = { title, state, branch, hand, ask, check }
    }
  }
  const section = (head: string): string => {
    const i = block.indexOf(head)
    if (i < 0) return ''
    const lines = block.slice(i).split('\n')
    const out = [lines[0]]
    for (const l of lines.slice(1)) {
      if (!l.startsWith('- ') && !l.startsWith('2')) break
      out.push(l)
    }
    return out.join('\n')
  }
  const decisions = section('Recent decisions')
    .split('\n')
    .slice(1)
    .map((l) => l.split(':')[0])
  const pics = [...block.matchAll(/\/\S+\.(?:png|jpe?g|gif|webp)/gi)].map((m) => m[0])
  return {
    sessions,
    longQueue: tickets(/^Long queue/),
    piled: tickets(/^Piled/),
    load: block.split('\n').filter((l) => /^(Mac load|Heavy now:|Leaks:)/.test(l)),
    promises: section('Open promises'),
    watches: section('Open watches'),
    decisions,
    newestPicture: section('Pictures the person sent').match(/\/\S+/g)?.pop() ?? null,
    anyPicturePaths: pics.length > 0
  }
}

describe.skipIf(!FILES.length)('state block replay on a real Conductor history', () => {
  it('rebuilds every block, keeps the routing facts, and measures the saving', () => {
    const results: Record<string, unknown>[] = []
    const samples: Record<string, unknown>[] = []
    let mismatches = 0
    for (const file of FILES) {
      let prev: SentState | null = null
      const seen = new Map<string, string>()
      let cumOld = 0
      let cumNew = 0
      let rereadOld = 0
      let rereadNew = 0
      let calls = 0
      const ids = new Set<string>()
      const rows: {
        ts: string
        kind: string
        old: number
        neu: number
        same: boolean
        message: string
      }[] = []
      for (const raw of readFileSync(file, 'utf8').split('\n')) {
        if (!raw) continue
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw transcript rows
        let d: Record<string, any>
        try {
          d = JSON.parse(raw)
        } catch {
          continue
        }
        if (d.type === 'system' && d.subtype === 'compact_boundary') {
          cumOld = cumNew = 0
          prev = null
          seen.clear()
        }
        if (d.type === 'assistant' && !d.isSidechain) {
          const id = d.message?.id
          if (id && !ids.has(id)) {
            ids.add(id)
            if ((d.timestamp ?? '') >= FROM) {
              calls++
              rereadOld += cumOld
              rereadNew += cumNew
            }
          }
          continue
        }
        if (d.type !== 'user' || d.isSidechain) continue
        const c = d.message?.content
        const text =
          typeof c === 'string'
            ? c
            : Array.isArray(c)
              ? (c as { type?: string; text?: string }[])
                  .filter((x) => x?.type === 'text')
                  .map((x) => x.text ?? '')
                  .join('')
              : ''
        if (!text.startsWith(OPEN)) continue
        const end = text.indexOf(END)
        const block = text.slice(OPEN.length, end)
        const message = text.slice(end + END.length).trim()
        const old = parseOld(block)
        const liveTitles = new Set(
          old.manifest.map((l) => sessionFacts(l)?.[1].title).filter((t): t is string => !!t)
        )
        // Memory as the old block showed it: the index (newest first) with the full text of matched entries.
        const full = new Map(old.memmatch.map((r) => [r.key, r]))
        const memory: MemoryRow[] = []
        const have = new Set<string>()
        for (const r of [...old.index, ...old.memmatch]) {
          if (have.has(r.key)) continue
          have.add(r.key)
          memory.push(full.get(r.key) ?? r)
        }
        for (const dcs of old.decisions) {
          const known = memory.find((r) => r.key === dcs.key)
          if (!known) memory.push({ key: dcs.key, kind: 'decision', text: dcs.text, updatedAt: 0 })
          else if (known.text.length < dcs.text.length) known.text = dcs.text
        }
        const live = new Set(
          memory
            .filter(
              (r) =>
                r.kind === 'history' &&
                liveTitles.has((r.text.match(/^Title:\s*(.+?)(?:\s+Task:|$)/m)?.[1] ?? '').trim())
            )
            .map((r) => r.key)
        )
        // A decision keeps its kind even when only the index named it.
        const decKeys = new Set(old.decisions.map((x) => x.key))
        for (const r of memory)
          if (decKeys.has(r.key) && !['decision', 'preference', 'plan'].includes(r.kind))
            r.kind = 'decision'
        const todos = old.todos
          ? [
              ...old.todos.items,
              ...Array.from(
                { length: Math.max(0, old.todos.count - old.todos.items.length) },
                () => '…'
              )
            ]
          : []
        const ts = Date.parse(d.timestamp)
        const { text: neu, sent } = buildStateBlock({
          manifest: newManifest(old.manifest, seen),
          load: old.load,
          git: old.git,
          todos,
          message,
          memory: memory.sort(
            (a, b) => (decKeys.has(b.key) ? 1 : 0) - (decKeys.has(a.key) ? 1 : 0)
          ),
          liveRecordKeys: live,
          promises: old.promises,
          watches: old.watches,
          pictures: old.pictures,
          prev,
          session: d.sessionId,
          now: ts
        })
        prev = sent
        const oldBlock = `${OPEN}${block}${END}\n\n`
        cumOld += oldBlock.length
        cumNew += neu.length
        if ((d.timestamp ?? '') < FROM) continue
        const fo = facts(oldBlock)
        const fn = facts(neu)
        const same =
          JSON.stringify({ ...fo, anyPicturePaths: 0 }) ===
          JSON.stringify({ ...fn, anyPicturePaths: 0 })
        if (!same) {
          mismatches++
          if (mismatches <= 3) samples.push({ file, ts: d.timestamp, old: fo, neu: fn })
        }
        const kind = message.startsWith('[Superagent] heartbeat')
          ? 'heartbeat'
          : message.startsWith('[Superagent] Watch')
            ? 'watch'
            : message.startsWith('[Superagent] Finished')
              ? 'finished'
              : message.startsWith('[Superagent]') || message.startsWith('[Conductor]')
                ? 'superagent-other'
                : 'person'
        if (process.env.TOKEN_AUDIT_BLOCKS)
          appendFileSync(
            process.env.TOKEN_AUDIT_BLOCKS,
            `${JSON.stringify({ file, ts: d.timestamp, message, old: oldBlock, neu })}\n`
          )
        rows.push({
          ts: d.timestamp,
          kind,
          old: oldBlock.length,
          neu: neu.length,
          same,
          message: message.slice(0, 160)
        })
        if (process.env.TOKEN_AUDIT_SAMPLES && rows.length % 40 === 1)
          writeFileSync(
            `${process.env.TOKEN_AUDIT_SAMPLES}-${results.length}-${rows.length}.txt`,
            `OLD\n${oldBlock}\nNEW\n${neu}`
          )
      }
      results.push({ file, rows, calls, rereadOld, rereadNew })
    }
    if (process.env.TOKEN_AUDIT_OUT)
      writeFileSync(
        process.env.TOKEN_AUDIT_OUT,
        JSON.stringify({ results, samples, mismatches }, null, 1)
      )
    expect(samples).toEqual([])
    expect(mismatches).toBe(0)
  })
})
