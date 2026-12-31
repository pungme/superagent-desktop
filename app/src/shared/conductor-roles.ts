/**
 * "use different agents" (2026-12-11): a spawn names the kind of agent it needs, and the brief starts with
 * that role's standing method, so a builder, a reviewer, a release hand and a researcher each work the way
 * that job is done. The Conductor picks the role without asking. Pure.
 */
export const ROLES = ['builder', 'reviewer', 'release', 'researcher'] as const
export type Role = (typeof ROLES)[number]

const METHOD: Record<Role, string> = {
  builder:
    'ROLE: builder. Make the change in your own branch, keep it small and in scope, run the targeted tests and the typecheck, look at the real result headless (pictures of the screens in light and dark for UI), commit, and report the commit and what you checked.',
  reviewer:
    'ROLE: reviewer. Do not edit the author\'s code. Read the diff against the person\'s words, run the checks, look at the real result headless (pictures, never the app in front on the person\'s screen), and end with VERDICT: pass | pass with notes | not tested | fail, a line NOT VERIFIED: (what you could not check, or `none`) and the findings. Report every blocker and major; at most 5 minor points (nits), each with file:line evidence; skip what CI or the tests already check. Minor points alone are "pass with notes", never a fail; when you found no problem and only could not do a run, it is "not tested", and NOT VERIFIED begins with that run (`iPhone run: no simulator was free`).',
  release:
    'ROLE: release hand. Do exactly the release the person named, nothing it did not carry; check the version, the notes, the CI run and the published result yourself; if a tool is missing (gh, node) put /opt/homebrew/bin on PATH and `source ~/.nvm/nvm.sh` instead of stopping; fix small blockers of that release without asking and report them after.',
  researcher:
    'ROLE: researcher. Read-only: find the answer with evidence (files, commands, pages), do not change the project, and end with the finding, how sure you are, and the one next step you recommend.'
}

export function withRole(role: Role | undefined, task: string): string {
  return role ? `${METHOD[role]}\n\n${task}` : task
}

/** The brief without the method `withRole` put in front of it. */
export function withoutRole(task: string): string {
  // By its first words, not the whole text: a kept brief may carry an older wording.
  const m = /^\s*ROLE: (?:builder|reviewer|release hand|researcher)\. [^\n]*(?:\n\n|$)/.exec(task)
  return m ? task.slice(m[0].length).trimStart() : task
}

export const ROLE_HELP =
  'builder (change code), reviewer (independent check of someone else\'s work), release (cut or verify a release), researcher (read-only investigation)'
