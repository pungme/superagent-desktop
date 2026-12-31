/**
 * What changed in a list since the message before (2026-12-28, "The agent is hanging again"): the
 * [Conductor state] block was 38 KB (about 17k tokens) in front of every message, two thirds of it the same
 * open promises word for word, so a Conductor's conversation was full every quarter of an hour and
 * stood still for one to three minutes to make room. Pure; conductor-state-block.ts uses it.
 *
 * A unit is one line. An agent is known by its name, a promise by its words, any other line by itself.
 */
export type Units = Record<string, string>

/**
 * What only the clock or a counter moves is no change, in the fields Superagent writes itself and nowhere else:
 * how old a promise is, how long an agent is idle, how many messages it has. A number in anybody's words (a
 * report, a question) is what they say: "has 3 blockers" and "has 0 blockers" are not the same.
 */
export function steady(line: string): string {
  return (/^Long queue \(/.test(line) ? line.replace(/ has \d+ messages/g, ' has ~ messages') : line)
    .replace(/; \d+ (?:min|h|days) old(, STALE)?\)$/, '; ~ old$1)')
    .replace(/ · idle \d+ ?(?:min|h|days?)(?= · |$)/, ' · idle ~')
    .replace(/\s+/g, ' ')
    .trim()
}

const isItem = (l: string): boolean => l.startsWith('- ')

/** The other lines of the agent list, by what they are about: a new one replaces the one before. */
const NOTES: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^(Overlap: .+?) both change /, (m) => m[1]],
  [/^(Project|Piled|Long queue|Note|Chats not connected)\b/, (m) => m[1]],
  [/^\d+ closed /, () => 'Closed agents'],
  [/^(?:Sessions:|No sessions yet\.)$/, () => 'Sessions']
]

function keyOf(line: string, kind: 'agents' | 'lines'): string {
  if (!isItem(line)) {
    if (kind === 'agents')
      for (const [re, key] of NOTES) {
        const m = line.match(re)
        if (m) return key(m)
      }
    return steady(line)
  }
  if (kind === 'agents') {
    const [name, title] = line.slice(2).split(' · ')
    return name === '—' ? `${name} ${title ?? ''}` : name
  }
  const at = line.indexOf(' (waiting on:')
  return at > 0 ? line.slice(0, at) : steady(line)
}

const linesOf = (text: string): string[] => text.split('\n').filter((l) => l.trim())

export function unitsOf(text: string, kind: 'agents' | 'lines'): Units {
  const out: Units = {}
  for (const l of linesOf(text)) out[keyOf(l, kind)] = steady(l)
  return out
}

/** Whether `line` names one of these ("#55" is not in "#553"). */
const namesOne = (line: string, names: string[]): boolean => {
  const words = new Set(line.match(/#\d+|\b[A-Z]{2,6}-\d+\b/g) ?? [])
  return names.some((n) => words.has(n))
}
export const namesIn = (message: string): string[] => [...new Set(message.match(/#\d+|\b[A-Z]{2,6}-\d+\b/g) ?? [])].slice(0, 6)

/** An unchanged agent in a few words: who, its state, and whether the person is asked something. */
function agentWord(line: string): string {
  const [name, title, state] = line.slice(2).split(' · ')
  const who = name === '—' ? `"${title}"` : name
  const s = (state ?? '').replace(/^Waiting for .*/, 'Waiting')
  const asks = line.includes(' · ASKS THE PERSON') ? ', ASKS THE PERSON' : line.includes(' · may need the person') ? ', may need the person' : ''
  return `${who} ${s}${asks}`
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/**
 * The agent list as changes: every agent that is new, changed or named in the message in full, every
 * other one still by name and state, so the list is never a guess.
 */
export function agentChanges(whole: string, prev: Units, message: string): string {
  const names = namesIn(message)
  const out: string[] = []
  const same: string[] = []
  const notes: string[] = []
  const here = new Set<string>()
  for (const l of linesOf(whole)) {
    const key = keyOf(l, 'agents')
    here.add(key)
    const changed = prev[key] !== steady(l)
    if (!isItem(l)) {
      if (changed || /^Project: /.test(l)) notes.push(l)
    } else if (changed || names.includes(key)) out.push(l)
    else same.push(agentWord(l))
  }
  const left = Object.keys(prev).filter((k) => !here.has(k))
  const gone = left.filter((k) => isItem(prev[k]))
  const over = left.filter((k) => !isItem(prev[k]))
  // "Sessions:" stands in front of the lines below, in our words.
  const head = notes.filter((l) => /^Project: /.test(l))
  const rest = notes.filter((l) => !/^Project: |^Sessions:$/.test(l))
  return [
    ...head,
    ...(out.length ? ['Agents that changed since your last message, or that it names:', ...out] : []),
    ...(same.length ? [`${out.length ? 'Other agents' : 'Agents'}, unchanged (conductor_list_sessions has the whole list): ${same.join('; ')}`] : []),
    ...(gone.length ? [`Not in the list any more (closed or removed): ${gone.join(', ')}`] : []),
    ...(over.length ? [`No longer so: ${over.join('; ')}`] : []),
    ...rest
  ].join('\n')
}

/** Any other list: its new and changed lines under their own heading, the rest as a count, and by name what went. */
export function lineChanges(whole: string, prev: Units, message: string, again: string, went: string): string {
  const names = namesIn(message)
  const groups: { head: string; items: string[] }[] = []
  for (const l of linesOf(whole)) {
    if (isItem(l) && groups.length) groups[groups.length - 1].items.push(l)
    else groups.push({ head: l, items: [] })
  }
  const out: string[] = []
  const here = new Set<string>()
  for (const g of groups) {
    for (const l of [g.head, ...g.items]) here.add(keyOf(l, 'lines'))
    if (!g.items.length) {
      if (prev[keyOf(g.head, 'lines')] !== steady(g.head)) out.push(g.head)
      continue
    }
    const fresh = g.items.filter((l) => prev[keyOf(l, 'lines')] !== steady(l))
    // What the message is about, near the message: the newest few.
    const named = g.items.filter((l) => !fresh.includes(l) && namesOne(l, names)).slice(-3)
    const show = g.items.filter((l) => fresh.includes(l) || named.includes(l))
    const rest = g.items.length - show.length
    const stale = g.items.filter((l) => !show.includes(l) && /, STALE\)$/.test(l)).length
    const title = g.head.replace(/\s*[(:].*$/, '')
    if (fresh.length) out.push(g.head, ...show)
    else if (show.length) out.push(`${title}, about what this message names:`, ...show)
    const where = /^(Answered|Questions settled)/.test(g.head) ? 'never call these open' : again
    // Under the heading that stands above the shown ones already.
    if (rest) out.push(`${show.length ? `- and ${rest} more` : `${title}: ${rest}`} as before${stale ? `, ${stale} of them STALE` : ''} (${where}).`)
  }
  // An answered question stays answered when it leaves the list.
  const gone = Object.keys(prev).filter((k) => !here.has(k) && isItem(prev[k]) && (prev[k].includes(' (waiting on:') || k.startsWith('- ⏱')))
  if (gone.length) out.push(`${went}: ${gone.map((k) => clip(k.slice(2), 90)).join('; ')}`)
  return out.join('\n')
}

/** How much of a promise's "done when" a whole block repeats: half of all promises' words were that. */
export const DONE_WHEN_MAX = 90

/**
 * Every open promise for a whole block: what, on whom, how old and whether it is stale as they are; a long
 * "done when" is cut unless the message names who it waits on. It was said in full when it was new.
 */
export function shortPromises(whole: string, message: string): string {
  const names = namesIn(message)
  let cut = false
  const lines = whole.split('\n').map((l) => {
    const m = isItem(l) && !namesOne(l, names) ? l.match(/^(.*? \(waiting on: .*?; done when: )(.*)(; [^;]+ old(?:, STALE)?\))$/) : null
    if (!m || m[2].length <= DONE_WHEN_MAX) return l
    cut = true
    return `${m[1]}${clip(m[2], DONE_WHEN_MAX)}${m[3]}`
  })
  return cut ? [...lines, 'A "done when" that ends in … is cut: conductor_recall with its words has the rest. Read it before you close that promise.'].join('\n') : whole
}
