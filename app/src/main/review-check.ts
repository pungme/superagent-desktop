/**
 * Recording that a failed review's findings were checked (shared/review-check.ts). A claim is not enough:
 * the fix has to be a real commit made after the reviewed revision, the revision that was checked has to
 * hold it, and the quoted line has to be one that commit put in or took out. Whoever wrote the reviewed
 * work, or the fix, cannot clear it.
 */
import { squeeze, type CheckResult, type Finding, type FindingCheck, type ReviewCheck } from '../shared/review-check'

export type Git = (args: string[]) => Promise<string | null>

export interface CheckInput {
  n: number
  result: CheckResult
  fixed_in?: string
  file?: string
  quote?: string
  evidence: string
}

export interface CheckRequest {
  git: Git
  /** The project's main ("origin/main"). */
  main: string
  record: ReviewCheck
  /** When the reviewer started; stands in for the reviewed revision when that is not known. */
  reviewStartedAt: number | null
  revision: string
  by: string
  /** The checker wrote the work that was reviewed. */
  isAuthor: boolean
  /** Commits the checker made itself (its worktree's own log). */
  ownCommits: Set<string>
  items: CheckInput[]
  now: number
}

const HASH = /^[0-9a-f]{7,40}$/i
/** What a checker may quote: long enough to mean one place. */
export const MIN_QUOTE = 12

async function commitOf(git: Git, ref: string): Promise<string | null> {
  return HASH.test(ref) ? git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) : null
}
const contains = async (git: Git, rev: string, commit: string): Promise<boolean> =>
  (await git(['merge-base', '--is-ancestor', commit, rev])) !== null

const has = async (git: Git, rev: string, file: string, quote: string): Promise<boolean> =>
  squeeze((await git(['show', `${rev}:${file}`])) ?? '').includes(squeeze(quote))

export const fixesOnMain = async (git: Git, main: string, c: ReviewCheck): Promise<boolean> => {
  const last = new Map(c.checks.map((x) => [x.n, x]))
  for (const x of last.values()) if (x.fixedIn && x.result === 'fixed' && !(await contains(git, main, x.fixedIn))) return false
  return true
}

/** The record with these checks added, or why it was refused (then nothing is recorded). */
export async function addChecks(r: CheckRequest): Promise<{ ok: true; record: ReviewCheck } | { ok: false; why: string[] }> {
  const { git, record } = r
  const revision = await commitOf(git, r.revision)
  if (!revision) return { ok: false, why: [`revision ${r.revision} is not a commit of this project`] }
  const why: string[] = []
  const add: FindingCheck[] = []
  for (const i of r.items) {
    const no = (w: string): void => void why.push(`finding ${i.n}: ${w}`)
    const finding: Finding | undefined = record.findings.find((f) => f.n === i.n)
    if (!finding) {
      no(`the review has no finding ${i.n}`)
      continue
    }
    const base = { n: i.n, result: i.result, evidence: i.evidence.trim(), revision, by: r.by, at: r.now }
    if (i.result === 'open') {
      add.push(base)
      continue
    }
    if (r.isAuthor) {
      no('the agent whose work was reviewed cannot clear it; another agent or the Conductor has to look')
      continue
    }
    const file = i.file?.trim() ?? ''
    const quote = i.quote?.trim() ?? ''
    if (!file || squeeze(quote).length < MIN_QUOTE) {
      no(`give the file and a quote of its code (at least ${MIN_QUOTE} characters)`)
      continue
    }
    if (i.result === 'not_a_problem') {
      if (await has(git, revision, file, quote)) add.push({ ...base, file, quote })
      else no(`${file} at ${revision.slice(0, 8)} does not contain that quote`)
      continue
    }
    const fix = await commitOf(git, i.fixed_in ?? '')
    if (!fix) no(`fixed_in ${i.fixed_in ?? '(missing)'} is not a commit of this project`)
    else if (r.ownCommits.has(fix)) no(`${r.by} made ${fix.slice(0, 8)} itself; somebody else has to check that fix`)
    else if (!(await contains(git, revision, fix))) no(`${revision.slice(0, 8)} does not contain ${fix.slice(0, 8)}`)
    else if (
      record.reviewed
        ? await contains(git, record.reviewed, fix)
        : Number(await git(['show', '-s', '--format=%ct', fix])) * 1000 < (r.reviewStartedAt ?? 0)
    )
      no(`${fix.slice(0, 8)} was already there when the review found the problem`)
    else {
      const [after, before, now] = await Promise.all([
        has(git, fix, file, quote),
        has(git, `${fix}^`, file, quote),
        has(git, revision, file, quote)
      ])
      if (after === before) no(`${fix.slice(0, 8)} neither added nor removed that line in ${file}`)
      else if (now !== after) no(`that change to ${file} is no longer in ${revision.slice(0, 8)}`)
      else add.push({ ...base, fixedIn: fix, file, quote })
    }
  }
  if (why.length) return { ok: false, why }
  const next = { ...record, checks: [...record.checks, ...add] }
  return { ok: true, record: { ...next, onMain: await fixesOnMain(git, r.main, next) } }
}
