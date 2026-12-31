import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Computer use works inside Superagent's window except where an agent could answer a request or
// widen its own powers (shared/self-guard.ts). A component that calls one of these APIs draws a
// control an agent could press (the Terminal's shell too: termWrite types into the person's own pty): it must carry the mark (data-agent-off) or the page must be sealed.
const CALLS =
  /resolveGuardrailAsk|resolveAsk\(|asksAnswer\(|requestLoginApproval|setComputerUse\(|setPermissionMode\(|conductorAutoAllow|remoteSetEnabled|browsersImport|conductorAnswer|conductorBulkAnswer|hooksInstall|companionPairDecide|todayAsk|skillsAddInstall|conductorRuleAction|loginsSave|termWrite|termCreate|keysAnswer|keyUseAnswer|answerKeyUse|keysCancel|keysRemove|keysDisallow|routinesSetEnabled|routinesRunNow|cove\.inbox\b/
const LOGIC_ONLY = new Set(['state.ts'])
// Files whose controls are covered elsewhere: the page is sealed whole by Settings (data-agent-sealed,
// every section except general / keyboard / statistics / about), or the buttons are drawn by a marked child.
const COVERED_ELSEWHERE = new Set([
  'components/ConductorRules.tsx', // Settings → Conductor, sealed page
  'components/LoginsSettings.tsx', // Settings → Logins, sealed page
  'components/SkillsPanel.tsx', // Settings → Skills, sealed page
  'components/ConductorPanel.tsx' // Allow / Deny and ask options are PermissionButtons / ConductorCardAsk (marked)
])

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(tsx|ts)$/.test(n) && !/\.test\./.test(n)) out.push(p)
  }
  return out
}

describe('controls that answer or widen are marked for computer use', () => {
  it('every renderer file that calls them carries data-agent-off, a fence or a sealed page', () => {
    const root = join(__dirname, '..')
    const bad: string[] = []
    for (const f of walk(root)) {
      const rel = f.slice(root.length + 1)
      if (LOGIC_ONLY.has(rel) || COVERED_ELSEWHERE.has(rel) || rel.startsWith('dot/')) continue
      const s = readFileSync(f, 'utf8')
      if (CALLS.test(s) && !/data-agent-(off|sealed|fence)|AgentFence/.test(s)) bad.push(rel)
    }
    expect(bad).toEqual([])
  })
})
