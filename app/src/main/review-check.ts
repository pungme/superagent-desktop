/**
 * Recording that a failed review's findings were checked (shared/review-check.ts). A claim is not enough,
 * and neither is history: a rebase or a squash makes old commits look new, so contents are compared. The
 * quoted line has to stand differently in the reviewed revision than after the fix. Whoever wrote the
 * reviewed work, or the fix, cannot clear it. A question git cannot answer is a refusal, never a yes.
 */
import { WHOLE_REASON, checkTotals, latestChecks, squeeze, type CheckResult, type Finding, type FindingCheck, type ReviewCheck } from '../shared/review-check'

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
  revision: string
  by: string
  /** The checker wrote the work that was reviewed. */
  isAuthor: boolean
  /** Commits the checker made itself (its worktree's own log). */
  ownCommits: Set<string>
  /** Where the author's branch stands now; null when unknown, 'none' when the review was of main itself, 'gone' when its folder was cleared away. */
  author: string | null
  items: CheckInput[]
  now: number
  /** The files the review was about, when they were written down. */
  workFiles?: string[]
}

const HASH = /^[0-9a-f]{7,40}$/i
/** What a checker may quote: long enough to mean one place. */
export const MIN_QUOTE = 12
/** Dismissing a blocker or a major has no commit to show for it: it takes a reason in full. */
export const MIN_REASON = 80

/** Git gave no answer (a missing commit, a timeout): never read as a yes or a no. */
class GitSilent extends Error {}
async function ask(git: Git, args: string[]): Promise<string> {
  const out = await git(args)
  if (out === null) throw new GitSilent(`git could not answer (${args.join(' ').slice(0, 120)})`)
  return out
}

async function commitOf(git: Git, ref: string): Promise<string | null> {
  return HASH.test(ref) ? (await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) || null : null
}
/** `commit` is in the history of `rev`. */
export const contains = async (git: Git, rev: string, commit: string): Promise<boolean> =>
  (await ask(git, ['rev-list', '--max-count=1', commit, `^${rev}`])) === ''

/** `rev` has everything `commit` brings: in its history, or squashed or rebased (merging it would change nothing). */
async function includes(git: Git, rev: string, commit: string): Promise<boolean> {
  if (await contains(git, rev, commit)) return true
  const merged = await git(['merge-tree', '--write-tree', rev, commit]) // null: a conflict, so not the same
  return !!merged && merged.split('\n')[0] === (await ask(git, ['rev-parse', `${rev}^{tree}`]))
}

/** The file's object at a revision; null when it has no such file there. */
async function blobOf(git: Git, rev: string, file: string): Promise<string | null> {
  const m = /^\d+ blob ([0-9a-f]+)\t/.exec(await ask(git, ['ls-tree', '--full-tree', rev, '--', file]))
  return m ? m[1] : null
}
async function has(git: Git, rev: string, file: string, quote: string): Promise<boolean> {
  const blob = await blobOf(git, rev, file)
  return !!blob && squeeze(await ask(git, ['cat-file', 'blob', blob])).includes(squeeze(quote))
}

/** The checker's own commits that changed this file (against every parent: a merge only passes work on). */
async function ownChanges(git: Git, own: Set<string>, file: string): Promise<{ commit: string; parents: string[] }[]> {
  const out: { commit: string; parents: string[] }[] = []
  for (const c of own) {
    if (!(await commitOf(git, c))) continue // git has thrown it away: nothing holds it any more
    const parents = (await ask(git, ['rev-list', '--parents', '--max-count=1', c])).split(' ').slice(1)
    const blob = await blobOf(git, c, file)
    let changed = true
    for (const p of parents) if ((await blobOf(git, p, file)) === blob) changed = false
    if (changed && (blob || parents.length)) out.push({ commit: c, parents })
  }
  return out
}

/** Whether the line stands after the fix the way a check says: there, or gone. */
const stands = async (git: Git, rev: string, x: FindingCheck): Promise<boolean> =>
  (await has(git, rev, x.file!, x.quote!)) === !x.gone

/** Main has the fixed content, and got it from this work (a line main never had is not "fixed on main"). */
async function onMain(git: Git, main: string, reviewed: string, x: FindingCheck): Promise<boolean> {
  if (!(await stands(git, main, x))) return false
  if (await includes(git, main, x.fixedIn!)) return true
  const base = await ask(git, ['merge-base', main, reviewed])
  return !x.gone && !(await stands(git, base, x))
}

/** A question git cannot answer counts as no. */
export const sure = async (q: Promise<boolean>): Promise<boolean> => {
  try {
    return await q
  } catch (e) {
    if (e instanceof GitSilent) return false
    throw e
  }
}

/**
 * Everything in `head` was looked at in `seen`, but for what main brought in: `head` is what git itself makes of
 * `seen` and the main it holds. A conflict somebody settled by hand, or an edit slipped into a merge, is not.
 */
export async function onlyMainNew(git: Git, main: string, seen: string, head: string): Promise<boolean> {
  if (await includes(git, seen, head)) return true
  const base = await ask(git, ['merge-base', main, head])
  if (await contains(git, seen, base)) return false // no newer main in it: what is new is the author's
  const merged = await git(['merge-tree', '--write-tree', seen, base])
  if (!merged) return false
  const tree = merged.split('\n')[0]
  // A commit nobody points to, only to compare with; git clears it away.
  const both = await ask(git, ['-c', 'user.name=Superagent', '-c', 'user.email=review@localhost', 'commit-tree', tree, '-p', seen, '-p', base, '-m', 'compare'])
  return includes(git, both, head)
}

/** The commits on a branch that nobody looked at, newest first: what main brought in is not named. */
async function unseenCommits(git: Git, main: string, seen: string[], head: string): Promise<string> {
  const line = (await ask(git, ['rev-list', '--first-parent', '--max-count=30', head, `^${main}`])).split('\n').filter(Boolean)
  const named: string[] = []
  for (const c of line) {
    let looked = false
    for (const s of seen) looked ||= await sure(onlyMainNew(git, main, s, c))
    if (looked) break
    const parent = await commitOf(git, (await git(['rev-parse', '--verify', '--quiet', `${c}^1`])) ?? '')
    if (!parent || !(await sure(onlyMainNew(git, main, parent, c)))) named.push(c)
  }
  if (!named.length) named.push(head)
  const said: string[] = []
  for (const c of named.slice(0, 3)) said.push(await ask(git, ['log', '-1', '--abbrev=8', '--format=%h "%s"', c]))
  const more = named.length - said.length
  return `nobody looked at ${said.join(', ')}${more ? ` and ${more} more commit${more === 1 ? '' : 's'}` : ''} on its branch`
}

/** What a commit's change of a file took out and put in, by hunk, with one line around it. */
function hunksOf(diff: string): { old: string; now: string; out: string[]; first: boolean; last: boolean }[] {
  return diff
    .split(/^(?=@@ )/m)
    .slice(1)
    .map((h) => {
      const lines = h.split('\n').slice(1).filter((l) => /^[ +-]/.test(l))
      const side = (skip: string): string => squeeze(lines.filter((l) => l[0] !== skip).map((l) => l.slice(1)).join('\n'))
      return {
        old: side('+'),
        now: side('-'),
        out: lines.filter((l) => l[0] === '-').map((l) => squeeze(l.slice(1))),
        first: lines[0]?.[0] !== ' ',
        last: lines.at(-1)?.[0] !== ' '
      }
    })
}

/**
 * Main had this fix and has the old code again: the line the check quoted stands as before the fix, and what the
 * fix replaced is back. Later work that wrote something else there is not that.
 */
async function undone(git: Git, main: string, x: FindingCheck, landed: boolean): Promise<boolean> {
  if (await stands(git, main, x)) return false
  if (!landed && !(await contains(git, main, x.fixedIn!))) return false
  if (x.gone) return true // what the fix took out is there again
  const at = async (rev: string): Promise<string | null> => {
    const blob = await blobOf(git, rev, x.file!)
    return blob ? await ask(git, ['cat-file', 'blob', blob]) : null
  }
  const [then, fix, now] = [await at(`${x.fixedIn}^1`), await at(x.fixedIn!), await at(main)]
  if (now === null || then === null) return now === then // the fix made the file; without it there is none
  const quote = squeeze(x.quote!)
  const all = hunksOf(await ask(git, ['diff', '--no-color', '--no-ext-diff', '-U1', `${x.fixedIn}^1`, x.fixedIn!, '--', `:(top,literal)${x.file}`]))
  const about = all.filter((h) => h.now.includes(quote) && !h.old.includes(quote))
  const lines = (s: string | null): Set<string> => new Set((s ?? '').split('\n').map(squeeze))
  const [had, has] = [lines(fix), lines(now)]
  const body = squeeze(now)
  return (about.length ? about : all).some(
    (h) =>
      h.out.some((l) => l.length >= MIN_QUOTE && has.has(l) && !had.has(l)) ||
      (!!h.old && !squeeze(fix ?? '').includes(h.old) && (h.first ? body.startsWith(h.old) : h.last ? body.endsWith(h.old) : body.includes(h.old))) ||
      // Lines only added at the end or the start of a file: it ends (starts) where it did before.
      (!!h.old && !h.out.length && (h.last ? body.endsWith(h.old) : h.first && body.startsWith(h.old)))
  )
}

/** The findings whose checked fix was taken back on main since: open again, with main as the evidence. */
export async function undoneOnMain(git: Git, main: string, c: ReviewCheck, now = 0): Promise<FindingCheck[]> {
  const out: FindingCheck[] = []
  for (const x of latestChecks(c).values())
    if (x.result === 'fixed' && x.file && x.quote && (await sure(undone(git, main, x, c.onMain))))
      out.push({
        n: x.n,
        result: 'open',
        evidence: `The fix ${x.fixedIn!.slice(0, 8)} was taken back on main: ${x.file} has the code from before it again.`,
        revision: (await git(['rev-parse', main])) ?? main,
        by: SUPERAGENT,
        at: now
      })
  return out
}
/** Who wrote a check that Superagent itself made from git. */
export const SUPERAGENT = 'Superagent'

export type Standing = Pick<ReviewCheck, 'onMain' | 'workOnMain' | 'authorHas' | 'authorLanded'>
/**
 * Where the checked fixes stand now. On main once is on main (later work may move the line on), unless main took
 * the fix back; the author's
 * side is asked anew each time: a new commit of its own is work nobody checked, until it is on main. What main
 * brought into its branch is not its work, and with everything on main it owes nothing.
 * `tell` gets the one reason why the author's side does not have it, in words.
 */
export async function standing(
  git: Git,
  main: () => Promise<string>,
  c: ReviewCheck,
  author: string | null,
  tell?: (why: string) => void
): Promise<Standing> {
  // Findings often share a file and revision. Reuse those reads for this
  // refresh only; a later refresh must see changes to the author's branch.
  const run = git
  const reads = new Map<string, Promise<string | null>>()
  git = (args) => {
    const key = JSON.stringify(args)
    let result = reads.get(key)
    if (!result) {
      result = run(args)
      reads.set(key, result)
    }
    return result
  }
  const answered = [...latestChecks(c).values()].filter((x) => x.result !== 'open')
  const fixed = answered.filter((x) => x.result === 'fixed')
  const out: Standing = { onMain: c.onMain, workOnMain: c.workOnMain, authorHas: author === 'none', authorLanded: c.authorLanded }
  let ref: string | null = null
  const mainNow = async (): Promise<string> => (ref ??= await main())
  // Taken back on main since: not fixed, wherever else the fix still is.
  const back = fixed.length ? await undoneOnMain(git, await mainNow(), c) : []
  if (back.length) {
    tell?.(`finding ${back[0].n}: ${back[0].evidence}`.replace(/\.$/, ''))
    return { onMain: false, workOnMain: c.workOnMain, authorHas: false, authorLanded: undefined }
  }
  if (!c.onMain || !c.workOnMain) {
    const m = await mainNow()
    out.onMain = await sure(
      (async () => {
        for (const x of fixed) if (!(await onMain(git, m, c.reviewed!, x))) return false
        return answered.length > 0
      })()
    )
    out.workOnMain =
      author === 'none' ||
      (!!c.reviewed && (await sure(includes(git, m, c.reviewed)))) ||
      (!!author && author !== 'gone' && (await sure(includes(git, m, author))))
  }
  // No folder, so nothing of its own but what is on main.
  if (author === 'gone') {
    out.authorHas = checkTotals(c).resolved && out.onMain && out.workOnMain
    if (!out.authorHas) tell?.(`its folder was cleared away and ${out.onMain ? 'the reviewed work is' : 'the fixes are'} not on main`)
  } else if (!author) tell?.('its folder could not be read')
  else if (author !== 'none' && checkTotals(c).resolved)
    out.authorHas = await sure(
      (async () => {
        // Stays when git gives no answer below.
        tell?.(`git could not compare its branch (${author.slice(0, 8)}) with what was checked`)
        if (author === c.authorLanded) return true
        const m = await mainNow()
        if (out.onMain && out.workOnMain && (await includes(git, m, author))) {
          out.authorLanded = author
          return true
        }
        const base = await ask(git, ['merge-base', m, author])
        for (const x of answered) {
          // Gone from the author's branch: only main itself may have moved the line on, after the fix landed.
          if (!(await stands(git, author, x)) && !(out.onMain && !(await stands(git, base, x)))) {
            tell?.(`its branch (${author.slice(0, 8)}) does not have what was checked for finding ${x.n} in ${x.file}`)
            return false
          }
          if (await onlyMainNew(git, m, x.revision, author)) continue
          if (!c.authorLanded || !(await onlyMainNew(git, m, c.authorLanded, author))) {
            if (tell) tell(await unseenCommits(git, m, [x.revision, ...(c.authorLanded ? [c.authorLanded] : [])], author))
            return false
          }
        }
        return true
      })()
    )
  return out
}

/** The commit a branch stood on at a moment, from its own reflog ("<hash> HEAD@{<unix time>}" lines, newest first). */
export function headAt(reflog: string, atMs: number): string | null {
  for (const l of reflog.split('\n')) {
    const m = /^([0-9a-f]{40}) .*@\{(\d+)\}$/.exec(l.trim())
    if (m && Number(m[2]) * 1000 <= atMs) return m[1]
  }
  return null
}

/** Hashes a text names in a sentence about the review ("Re-review of 09b40cb8 failed"). */
export const reviewedHashes = (text: string): string[] =>
  [...text.matchAll(/[^\n]*?review[^\n]*/gi)].flatMap((l) => [...l[0].matchAll(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g)].map((m) => m[0]))

/** The file a finding names ("Sources/EditorModel.swift:5344"), by its last part; null when it names none. */
export const filesNamed = (text: string): string[] =>
  [...text.matchAll(/[\w@+./-]*[\w@+-]\.[a-z]\w{0,9}(?=:\d)/gi)].map((m) => m[0].split('/').pop()!.toLowerCase())

/** The record with these checks added, or why it was refused (then nothing is recorded). */
export async function addChecks(r: CheckRequest): Promise<{ ok: true; record: ReviewCheck } | { ok: false; why: string[] }> {
  try {
    return await judge(r)
  } catch (e) {
    if (e instanceof GitSilent) return { ok: false, why: [`${e.message}, so nothing can be shown; try again`] }
    throw e
  }
}

/**
 * A review without findings is answered for the whole work (2026-12-28, "every red label needs a way to be settled"):
 * why this check cannot do that, or null. The revision has to hold all that was reviewed, the quote has to be from
 * it, and whoever changed any of its files is no judge of it.
 */
async function notWhole(r: CheckRequest, reviewed: string, revision: string): Promise<string | null> {
  const { git } = r
  if (!(await includes(git, revision, reviewed))) return `${revision.slice(0, 8)} does not hold all of the reviewed work (${reviewed.slice(0, 8)}); look at a commit that does`
  // As written down when the review began; else what the branch changed since it left main (nothing once that landed).
  const files = new Set(
    r.workFiles?.length ? r.workFiles : (await ask(git, ['diff', '--name-only', await ask(git, ['merge-base', r.main, reviewed]), reviewed])).split('\n').filter(Boolean)
  )
  if (!files.size) return 'which files the review was about is not known, so nobody can be told apart from who made them; it takes a new review (conductor_review with rereview_of)'
  for (const i of r.items) {
    const file = i.file?.trim().replace(/^\.\//, '') ?? ''
    if (i.result !== 'open' && file && !files.has(file)) return `${file} is not part of the reviewed work; quote code of the work itself`
  }
  for (const f of files) {
    const own = await ownChanges(git, r.ownCommits, f)
    if (own.length) return `${r.by} changed ${f} itself (${own[0].commit.slice(0, 8)}), which is part of this work; somebody else has to check it`
  }
  return null
}

async function judge(r: CheckRequest): Promise<{ ok: true; record: ReviewCheck } | { ok: false; why: string[] }> {
  const { git, record } = r
  const revision = await commitOf(git, r.revision)
  if (!revision) return { ok: false, why: [`revision ${r.revision} is not a commit of this project`] }
  const reviewed = record.reviewed ? await commitOf(git, record.reviewed) : null
  const why: string[] = []
  const add: FindingCheck[] = []
  if (record.whole && reviewed && !r.isAuthor && r.items.some((i) => i.result !== 'open')) {
    const no = await notWhole(r, reviewed, revision)
    if (no) return { ok: false, why: [no] }
  }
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
    if (!reviewed) {
      no('the version that was reviewed is not known or no longer in git, so nothing can be compared with it; it takes a new review (conductor_review with rereview_of)')
      continue
    }
    if (record.whole && (i.result !== 'not_a_problem' || base.evidence.length < WHOLE_REASON)) {
      no(`the review listed no findings, so there is no single fix to name: record not_a_problem, with at least ${WHOLE_REASON} characters on what you ran for the whole work and what it showed`)
      continue
    }
    const file = i.file?.trim().replace(/^\.\//, '') ?? ''
    const quote = i.quote?.trim() ?? ''
    if (!file || squeeze(quote).length < MIN_QUOTE) {
      no(`give the file and a quote of its code (at least ${MIN_QUOTE} characters)`)
      continue
    }
    const named = filesNamed(finding.text)
    const elsewhere = !record.whole && named.length > 0 && !named.includes(file.split('/').pop()!.toLowerCase())
    const then = await has(git, reviewed, file, quote)
    const now = await has(git, revision, file, quote)
    const own = await ownChanges(git, r.ownCommits, file)
    if (i.result === 'not_a_problem') {
      if (own.length) no(`${r.by} changed ${file} itself (${own[0].commit.slice(0, 8)}); somebody else has to judge this`)
      else if (!now) no(`${file} at ${revision.slice(0, 8)} does not contain that quote`)
      else if (!then) no(`that quote was not in ${file} when it was reviewed (${reviewed.slice(0, 8)}); if a change settled it, record it as fixed`)
      else if (finding.level !== 'minor' && elsewhere)
        no(`it is about ${named[0]}; quote the code there`)
      else if (finding.level !== 'minor' && base.evidence.length < MIN_REASON)
        no(`a ${finding.level} is only dismissed with a full reason (at least ${MIN_REASON} characters): what you ran or read, and why the reviewer was wrong`)
      else add.push({ ...base, file, quote })
      continue
    }
    const fix = await commitOf(git, i.fixed_in ?? '')
    if (!fix) no(`fixed_in ${i.fixed_in ?? '(missing)'} is not a commit of this project`)
    else if (r.ownCommits.has(fix)) no(`${r.by} made ${fix.slice(0, 8)} itself; somebody else has to check that fix`)
    else if (!(await contains(git, revision, fix))) no(`${revision.slice(0, 8)} does not contain ${fix.slice(0, 8)}`)
    else if (await contains(git, reviewed, fix)) no(`${fix.slice(0, 8)} was already there when the review found the problem`)
    else {
      const parent = await commitOf(git, (await git(['rev-parse', '--verify', '--quiet', `${fix}^1`])) ?? '')
      if (!parent) {
        no(`${fix.slice(0, 8)} has no commit before it to compare with`)
        continue
      }
      const after = await has(git, fix, file, quote)
      if (after === (await has(git, parent, file, quote))) 
        no(
          `${fix.slice(0, 8)} neither added nor removed that line in ${file}${
            then && !now
              ? '. It is gone since the review, so the fix that took it out was probably squashed together with the reviewed work: check it at the commit on the branch, or quote the lines around the gap as they join now'
              : ''
          }`
        )
      else if (after === then)
        no(`that line was ${then ? 'already' : 'not'} in ${file} when it was reviewed (${reviewed.slice(0, 8)}): it is the work that was reviewed, not a fix`)
      else if (now !== after) no(`that change to ${file} is no longer in ${revision.slice(0, 8)}`)
      else if (finding.level !== 'minor' && elsewhere && base.evidence.length < MIN_REASON)
        no(`it is about ${named[0]}, not ${file}; for a ${finding.level} fixed somewhere else, say in full how that change settles it (at least ${MIN_REASON} characters)`)
      else {
        let mine: string | null = null
        for (const c of own) {
          if ((await has(git, c.commit, file, quote)) !== after) continue
          const before = await Promise.all(c.parents.map((p) => has(git, p, file, quote)))
          if (!before.includes(after)) mine = c.commit
        }
        // The same change under another commit id: squashed or rebased since.
        if (mine) no(`${r.by} made that change itself (${mine.slice(0, 8)}); somebody else has to check it`)
        else add.push({ ...base, fixedIn: fix, file, quote, ...(after ? {} : { gone: true }) })
      }
    }
  }
  if (why.length) return { ok: false, why }
  const next = { ...record, checks: [...record.checks, ...add], onMain: false, workOnMain: false }
  return { ok: true, record: { ...next, ...(await standing(git, async () => r.main, next, r.author)) } }
}
