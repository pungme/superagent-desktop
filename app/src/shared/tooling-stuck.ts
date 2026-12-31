/**
 * "conductor should never get stuck" (2026-12-11). An agent that stops on a tooling problem (the `gh`
 * command is not found, a PATH without Homebrew, a missing node, a refused permission) is not waiting for
 * the person: the Conductor unblocks it or gives the step to another agent. `toolingStuckIn` reads the agent's last
 * words; `toolingNote` is the line added to the idle and stalled notices that go to Main.
 */
export interface ToolingStuck {
  tool: string
  /** What usually unblocks it on this Mac. */
  fix: string
}

const PATHS = 'export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"'

const KNOWN: { re: RegExp; tool: string; fix: string }[] = [
  {
    re: /command not found: ?gh\b|\bgh(?:: command not found| is not installed| not found)|(?:cannot|can['’]?t|could not|unable to) (?:find|locate|run) (?:the )?`?gh`?\b|gh CLI (?:is )?(?:not (?:installed|found|available)|missing)/i,
    tool: 'gh',
    fix: `the GitHub CLI is at /opt/homebrew/bin/gh; run it after \`${PATHS}\` (the release script stops with "gh is not installed" without it)`
  },
  {
    re: /command not found: ?(?:node|npm|npx|pnpm)\b|\b(?:node|npm|npx|pnpm)(?:: command not found| is not installed| not found)|(?:cannot|can['’]?t|could not) find (?:node|npm)\b/i,
    tool: 'node',
    fix: 'load node first: `source ~/.nvm/nvm.sh`'
  },
  {
    re: /\b(?:xcodebuild|xcrun|simctl)(?:: command not found| not found)|xcode-select: error/i,
    tool: 'Xcode tools',
    fix: 'use /usr/bin/xcrun, or `sudo xcode-select -s` is the person\'s step: say so in one line'
  },
  {
    re: /\bcommand not found: ?([\w.-]+)|\b([\w.-]+): command not found/i,
    tool: 'a command',
    fix: `check with \`${PATHS}; command -v <name>\`; Homebrew tools live in /opt/homebrew/bin`
  }
]

export function toolingStuckIn(text: string | undefined | null): ToolingStuck | null {
  const t = (text ?? '').slice(-1800)
  if (!t) return null
  for (const k of KNOWN) {
    const m = k.re.exec(t)
    if (m) {
      const named = k.tool === 'a command' ? (m[1] ?? m[2]) : k.tool
      return { tool: named || k.tool, fix: k.fix }
    }
  }
  return null
}

export function toolingNote(text: string | undefined | null): string {
  const s = toolingStuckIn(text)
  if (!s) return ''
  return ` THIS LOOKS LIKE A TOOLING PROBLEM, NOT A QUESTION FOR THE PERSON: it stopped on ${s.tool} (${s.fix}). Unblock it now: send it the fix in one line (conductor_send_to_session), and tell it to carry on; if it cannot go on, give the step to another agent. Your own checks (git, the page) stay yours. Tell the person only if it still cannot go on after that, in one line.`
}
