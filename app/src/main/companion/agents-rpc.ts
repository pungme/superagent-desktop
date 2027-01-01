import { z } from 'zod'
import type {
  AgentsMethod,
  RpcErrorCode,
  WireAccountMove,
  WireAgentDetails
} from '../../shared/companion-protocol'
import type { AgentDetails } from '../../shared/agent-card'
import { autoAllowRule } from './auto-allow-phone'
import type { RpcResult } from './rpc'

/**
 * Phone work package A. Agents: run a whole Conductor from the phone (rows 3, 4, 5, 11, 12, 17, 18).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `AgentsMethod` in
 * shared/companion-protocol.ts and a case below.
 *
 * `AGENTS_LEVEL` is `WireMachine.packages.agents`: 0 = not told to the phone, which then shows nothing of it.
 * 1 = every method of `AgentsMethod` (2026-12-28).
 */
export const AGENTS_LEVEL: number = 1

/** Only for a phone that said hello as the whole app (session.ts): never the share sheet's link. */
export const forFullPhone = (method: string): boolean =>
  method.startsWith('agents.') || method.startsWith('apps.') || method.startsWith('activity.') || method === 'conductor.autoAllow'

const id = z.string().min(1).max(200)
const chatParam = z.object({ chatId: id })
const projectParam = z.object({ workspaceId: id })
const moveParams = z.object({ workspaceId: id, chatId: id.optional(), to: id })

const ok = (result: unknown = {}): RpcResult => ({ ok: true, result })
const fail = (code: RpcErrorCode, message: string): RpcResult => ({ ok: false, error: { code, message } })

/** What a report may weigh as JSON: with everything else and the sealing it stays well under the 1 MB a frame takes. */
export const REPORT_BYTES = 400_000
const STEP_CHARS = 2_000
const INSTRUCTION_CHARS = 20_000

const weight = (s: string): number => Buffer.byteLength(JSON.stringify(s))
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** The report whole while it fits, else its beginning. */
function fitReport(text: string): { text: string; cut: boolean } {
  if (weight(text) <= REPORT_BYTES) return { text, cut: false }
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (weight(text.slice(0, mid)) <= REPORT_BYTES) lo = mid
    else hi = mid - 1
  }
  // Never half a surrogate pair at the end.
  const end = /[\uD800-\uDBFF]/.test(text[lo - 1] ?? '') ? lo - 1 : lo
  return { text: text.slice(0, end), cut: true }
}

export function wireDetails(d: AgentDetails, unmerged: number): WireAgentDetails {
  const report = d.report ? fitReport(d.report.text) : null
  return {
    ...(d.report && report ? { report: { text: report.text, at: d.report.at } } : {}),
    ...(report?.cut ? { reportCut: true } : {}),
    steps: d.steps.map((s) => ({ at: s.at, ...(s.tool ? { tool: s.tool } : {}), text: cut(s.text, STEP_CHARS) })),
    ...(d.instruction ? { instruction: { ...d.instruction, text: cut(d.instruction.text, INSTRUCTION_CHARS) } } : {}),
    background: d.background,
    commits: d.commits.map((c) => ({ ...c, subject: cut(c.subject, 300) })),
    unmerged: Math.max(unmerged, d.commits.length)
  }
}

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function agentsRpc(
  method: string,
  params: unknown,
  /** Which paired phone asks: its connection's own id. */
  phone = ''
): Promise<RpcResult | null> {
  switch (method as AgentsMethod) {
    case 'agents.details': {
      const p = chatParam.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const { detailsOf, unmergedOf } = await import('../conductor-tools')
      const d = await detailsOf(p.data.chatId)
      return d ? ok(wireDetails(d, unmergedOf(p.data.chatId))) : fail('not-found', 'not an agent')
    }
    case 'agents.moveAccount': {
      const p = moveParams.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const { workspaceId, chatId, to } = p.data
      const { inConductor, moveAgentAccount, moveLimitedAgents, conductorChatOf } = await import('../conductor-tools')
      if (!conductorChatOf(workspaceId)) return fail('not-found', 'no Conductor in this project')
      // An account by its id only: account-move also takes names, which is for the Conductor's words.
      if (to !== 'best') {
        const { listAccounts } = await import('../accounts')
        const known = (['claude', 'codex', 'antigravity'] as const).some((a) => listAccounts(a).some((x) => x.id === to))
        if (!known) return fail('not-found', 'That account is no longer on this Mac.')
      }
      if (chatId) {
        if (!inConductor(workspaceId, chatId)) return fail('not-found', 'not an agent of this project')
        const r = await moveAgentAccount(chatId, to)
        if (!r.ok || !r.account) return fail('unavailable', r.error ?? 'It could not be moved.')
        return ok({ moved: [{ chatId, account: r.account.name }] } satisfies WireAccountMove)
      }
      const r = await moveLimitedAgents(workspaceId, to)
      return ok({
        moved: r.moved,
        ...(r.error ? { why: r.error } : r.moved.length ? {} : { why: 'No agent here is on a used-up account.' })
      } satisfies WireAccountMove)
    }
    case 'agents.pullMain': {
      const p = projectParam.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const { conductorPullMain } = await import('../conductor-tools')
      const r = await conductorPullMain(p.data.workspaceId)
      return r.ok ? ok() : fail('unavailable', r.error ?? 'Could not pull.')
    }
    case 'agents.chats': {
      const p = projectParam.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const { connectableChats } = await import('../conductor-tools')
      // `conductor.enable` takes 200 at most.
      return ok({ chats: connectableChats(p.data.workspaceId).slice(0, 200).map((c) => ({ ...c, title: cut(c.title, 200) })) })
    }
    case 'agents.autoAllowRules': {
      const { autoAllowRules } = await import('../conductor-tools')
      return ok({ rules: autoAllowRules() })
    }
    case 'agents.autoAllowRule': {
      const { autoAllowRules, projectFolder, setAutoAllow } = await import('../conductor-tools')
      return autoAllowRule(phone, params, { rules: autoAllowRules, set: setAutoAllow, folder: projectFolder })
    }
    default:
      return null
  }
}
