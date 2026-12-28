import { randomUUID } from 'crypto'
import { z } from 'zod'
import type { AutoAllowAsk, RpcErrorCode, WireAutoAllowRule } from '../../shared/companion-protocol'
import { allowsMore } from '../auto-allow'
import { answerBytes, askDigest, signedBy } from '../secure-answer'
import { approvalKeyOf } from './devices'
import { machineId } from './identity'
import { connLog } from './conn-log'

/**
 * Auto-allow from a phone (package A, row 17). A rule is one Conductor's switch (main/auto-allow.ts): which
 * project, and whether it stays on after a restart. Taking one away, or making it end with a restart, only
 * stops something and is done at once. Adding one, or making it last, lets agents run commands without
 * asking: the Mac answers with a card, and only a signature by that phone's own key (Face ID, Touch ID or
 * the passcode, each time) over everything on it turns it on. The bytes and the check are the approvals'
 * (secure-answer.ts); `what` is in the digest, so neither signature is good for the other.
 *
 * No Electron and no store here: the switch and the names are handed in.
 */
export const AUTO_ALLOW_CARD_MS = 2 * 60_000

export interface AutoAllowDeps {
  /** Every project with a Conductor and how its switch stands. */
  rules: () => WireAutoAllowRule[]
  set: (workspaceId: string, on: boolean, keep: boolean) => Promise<unknown>
  /** Where the project is on this Mac: its name is not enough, an agent can change that. */
  folder: (workspaceId: string) => string
}

const wsId = z.string().min(1).max(200)
const params = z.union([
  z.object({ workspaceId: wsId, on: z.boolean(), keep: z.boolean() }).strict(),
  z
    .object({
      id: z.string().min(1).max(200),
      digest: z.string().regex(/^[0-9a-f]{64}$/),
      sig: z.string().min(1).max(400)
    })
    .strict()
])

type Res = { ok: true; result: unknown } | { ok: false; error: { code: RpcErrorCode; message: string } }
const no = (code: RpcErrorCode, message: string): Res => ({ ok: false, error: { code, message } })

interface Waiting {
  deviceId: string
  workspaceId: string
  keep: boolean
  folder: string
  ask: AutoAllowAsk
}
/** At most one card per phone: a newer one takes the older one's place. */
const waiting = new Map<string, Waiting>()

/** On one line: a name with a line break cannot write a line of the card. */
const oneLine = (s: string): string => s.replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()

function card(r: WireAutoAllowRule, folder: string, keep: boolean, now: number): AutoAllowAsk {
  const name = oneLine(r.project)
  return {
    id: `auto-allow-${randomUUID()}`,
    what: 'auto-allow',
    title: `Auto-allow for ${name}`,
    // The folder first, so no name can stand where it is read. Signed with the rest.
    command: `Folder: ${oneLine(folder)}\n\n` + (keep
      ? `Every permission request of the agents in “${name}” is allowed at once, also after Superagent restarts, until you turn it off.`
      : `Every permission request of the agents in “${name}” is allowed at once, until you turn it off or Superagent restarts.`),
    note: 'Agents then run commands and edit files on your Mac without asking. Computer use, saved logins, keys, sending mail and the phone remote still ask.',
    says: '',
    agent: '',
    project: r.project,
    chat: '',
    expiresAt: now + AUTO_ALLOW_CARD_MS
  }
}

/** `deviceId`: the paired phone whose connection this came over (session.ts), never what the frame says. */
export async function autoAllowRule(deviceId: string, raw: unknown, d: AutoAllowDeps): Promise<Res> {
  const p = params.safeParse(raw)
  if (!p.success) return no('bad-params', p.error.message)
  if (!deviceId) return no('unavailable', 'Open Superagent to change this.')
  const now = Date.now()

  if ('id' in p.data) {
    const { id, digest, sig } = p.data
    const w = waiting.get(deviceId)
    if (!w || w.ask.id !== id) return no('gone', 'That was answered or replaced already. Try again.')
    // Used up by its first answer, right or wrong.
    waiting.delete(deviceId)
    if (now >= w.ask.expiresAt) return no('gone', 'That took too long, so nothing was changed. Try again.')
    const key = approvalKeyOf(deviceId)
    const bytes = answerBytes({ machineId: machineId(), deviceId, id, digest, approve: true })
    if (askDigest(w.ask) !== digest || !key || !signedBy(key, bytes, sig)) {
      connLog(`auto-allow from ${deviceId} refused: ${key ? 'bad signature' : 'no key kept'}`)
      return no('unavailable', 'This device could not prove it was you, so nothing was changed. Turn it on at your Mac.')
    }
    const r = d.rules().find((x) => x.workspaceId === w.workspaceId)
    if (!r) return no('gone', 'That project has no Conductor any more.')
    if (r.project !== w.ask.project || d.folder(w.workspaceId) !== w.folder) return no('gone', 'That project changed meanwhile. Try again.')
    await d.set(w.workspaceId, true, w.keep)
    connLog(`auto-allow turned on from ${deviceId}${w.keep ? ', kept on' : ''}`)
    return { ok: true, result: { rules: d.rules() } }
  }

  const { workspaceId, on } = p.data
  const keep = on && p.data.keep
  const r = d.rules().find((x) => x.workspaceId === workspaceId)
  if (!r) return no('not-found', 'no Conductor in this project')
  if (allowsMore(r, on, keep)) {
    if (approvalKeyOf(deviceId) === null)
      return no(
        'unavailable',
        'This device cannot prove it is you: it needs a passcode, and Superagent open once since. Turn Auto-allow on at your Mac.'
      )
    const folder = d.folder(workspaceId)
    const ask = card(r, folder, keep, now)
    waiting.set(deviceId, { deviceId, workspaceId, keep, folder, ask })
    return { ok: true, result: { ask, rules: d.rules() } }
  }
  // It asks for less now: a card for more that still waits is not to undo that.
  if (waiting.get(deviceId)?.workspaceId === workspaceId) waiting.delete(deviceId)
  await d.set(workspaceId, on, keep)
  return { ok: true, result: { rules: d.rules() } }
}

/** For tests. */
export const forgetAutoAllowCards = (): void => waiting.clear()
