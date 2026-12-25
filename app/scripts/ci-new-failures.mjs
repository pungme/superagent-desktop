/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS */
// Which failed tests are not on the list of known ones. The Windows unit tests do not gate yet, and a
// run that is always red hides a new break: this names it, as a warning on the run and in its summary.
//   node scripts/ci-new-failures.mjs <vitest junit.xml> <known.txt> [--gate]
// known.txt: one "file > test name" a line, # for a comment. --gate: exit 1 on a new failure.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const unescape = (s) =>
  s
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')

/** The failed tests of a junit file, as "file > name". */
export function failedIn(xml) {
  const out = []
  for (const [, attrs, rest] of xml.matchAll(/<testcase\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    if (!/<(failure|error)\b/.test(rest ?? '')) continue
    const of = (name) => unescape(new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? '')
    out.push(`${of('classname').replace(/\\/g, '/')} > ${of('name')}`.replace(/\s+/g, ' '))
  }
  return out
}

export function newFailures(failed, known) {
  const list = new Set(known.split(/\r?\n/).filter((l) => l && !l.startsWith('#')))
  return failed.filter((f) => !list.has(f))
}

if (process.argv[1]?.endsWith('ci-new-failures.mjs')) {
  const [xml, known, gate] = process.argv.slice(2)
  // No results at all is worse than a failure: the run stopped before it wrote them.
  if (!existsSync(xml)) {
    console.log('::error::The unit tests wrote no results')
    process.exit(1)
  }
  const failed = failedIn(readFileSync(xml, 'utf8'))
  const fresh = newFailures(failed, readFileSync(known, 'utf8'))
  for (const f of fresh) console.log(`::warning title=New Windows failure::${f}`)
  const line = `${failed.length} failed, ${fresh.length} of them new`
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**${line}**\n${fresh.map((f) => `- ${f}\n`).join('')}`)
  process.exit(gate === '--gate' && fresh.length ? 1 : 0)
}
