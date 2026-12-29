import { devicesWithPush } from './devices'
import { notifyPrefs } from '../hooks'
import { getWorkspaceName } from '../store'
import { LOGIN_PHONE_LINE } from '../../shared/logins'
import { encryptedPayload, opaqueCollapseId, sealPush, type PushContent } from './push-crypto'
import type { PushAsk } from '../../shared/push-digest'

/**
 * What the Mac asks the relay to push, and when.
 *
 * The relay holds the APNs key; the Mac only composes the notification, and
 * seals it end to end for each phone before it leaves (sealPushFor). Push is
 * a nudge: the phone fetches the real state when opened, so payloads stay
 * small and never carry a full transcript. Nothing is pushed to a phone that
 * is on screen right now (it already sees the event live).
 */

export interface PushRequest {
  token: string
  env: 'production' | 'sandbox'
  payload: Record<string, unknown>
  collapseId?: string
  pushType?: 'alert'
}

export type PushKind = 'approval' | 'done' | 'needs-you' | 'test'

export interface PushEvent {
  kind: PushKind
  workspaceId?: string
  chatId?: string
  approvalId?: string
  /** For 'approval': what the agent wants to do. For 'done': the reply's first line. */
  detail?: string
  machineName: string
  /** What to call the agent in the copy. Defaults to Claude, the original one. */
  agent?: string
  /** An approval only the Mac can say yes to: told about, with nothing to press. */
  macOnly?: boolean
  /** A saved login's ask: answered at the Mac only, yes or no. */
  login?: boolean
  /** The phone this goes to can answer it itself, in the app, after Face ID. */
  secure?: 'key' | 'login'
  /** With it: its own title, when it is about a key and not a sign-in (shared/keys.ts). */
  line?: string
  /**
   * A project's push (shared/push-digest.ts): its own title and sentence, one per project, the
   * newest replacing the one before it on the lock screen.
   */
  digest?: { title: string; body: string; ask?: PushAsk }
}

/**
 * How long after telling a phone "it wants to use your Mac" the next such
 * notice for the same conversation is held back. Computer use asks often (an
 * app the first time, each step when that is turned on), every one of them
 * answered at the Mac: the phone need only hear that it is going on.
 */
export const MAC_ONLY_PUSH_GAP_MS = 2 * 60_000

/** Pure: whether a Mac-only question is worth another notification yet. */
export function macOnlyPushDue(
  lastAt: number | undefined,
  now: number,
  gap = MAC_ONLY_PUSH_GAP_MS
): boolean {
  return lastAt === undefined || now - lastAt >= gap
}

/**
 * Pure: the notification for an event, as the phone shows it. This is the
 * plain form; it never leaves the Mac as is — sealPushFor encrypts it.
 */
export function composePush(e: PushEvent): {
  payload: Record<string, unknown>
  collapseId: string
} {
  const project = e.workspaceId ? getWorkspaceName(e.workspaceId) : undefined
  const where = project ? `${e.machineName} · ${project}` : e.machineName
  const agent = e.agent || 'Claude'
  let title: string
  let body: string
  let category: string
  switch (e.kind) {
    case 'approval':
      if (e.secure) {
        // No button here: the whole command is read in the app, and Face ID comes before a yes.
        title = e.secure === 'key' ? `${agent} asks to use a key` : `${agent} asks to sign in`
        body = `${e.detail ? `${e.detail.slice(0, 120)}. ` : ''}Open to read it and answer.`
        category = 'DONE'
        break
      }
      if (e.login) {
        title = e.line ?? LOGIN_PHONE_LINE
        body = e.detail
          ? `${e.detail.slice(0, 120)}. Only your Mac can answer it.`
          : 'Only your Mac can answer it.'
        category = 'DONE'
        break
      }
      if (e.macOnly) {
        // No Approve to press: a phone's yes needs its Face ID, in the app.
        title = `${agent} wants to use your Mac`
        body = 'Open to allow it with Face ID, or answer on your Mac.'
        category = 'DONE'
        break
      }
      title = `${agent} wants to act`
      body = e.detail ? e.detail.slice(0, 140) : 'Approve or deny from here.'
      category = 'APPROVAL'
      break
    case 'done':
      title = e.digest?.title ?? `${agent} is done`
      body = e.digest?.body ?? (e.detail ? e.detail.slice(0, 140) : `${agent} finished.`)
      category = 'DONE'
      break
    case 'test':
      title = 'Notifications are on'
      body = `This phone will hear from ${e.machineName} when your agent needs you.`
      category = 'DONE'
      break
    default:
      title = e.digest?.title ?? `${agent} needs you`
      body =
        e.digest?.body ??
        (e.detail ? e.detail.slice(0, 140) : 'The agent is waiting for your input.')
      // ASK: the phone makes the question's own buttons (its notification extension).
      category = e.digest?.ask && e.chatId ? 'ASK' : 'DONE'
  }
  return {
    payload: {
      aps: {
        alert: { title, subtitle: where, body },
        sound: 'default',
        category,
        // One thread per project: iOS stacks a project's pushes together (and the phone's
        // communication intent keys the project's picture on it).
        'thread-id': e.workspaceId ?? e.chatId ?? 'superagent',
        'interruption-level': e.kind === 'approval' ? 'time-sensitive' : 'active'
      },
      sa: {
        kind: e.kind,
        chatId: e.chatId ?? null,
        workspaceId: e.workspaceId ?? null,
        approvalId: e.approvalId ?? null,
        ...(e.kind === 'needs-you' && e.digest?.ask && e.chatId ? { ask: e.digest.ask } : {})
      }
    },
    // A project's push replaces its previous one; an approval stays its own (it has buttons).
    collapseId:
      e.approvalId ??
      (e.digest && e.workspaceId ? `project:${e.workspaceId}` : (e.chatId ?? 'superagent'))
  }
}

/** The plain payload's readable parts, as the phone's extension restores them. */
export function pushContent(payload: Record<string, unknown>): PushContent {
  const aps = payload.aps as {
    alert: { title: string; subtitle?: string; body: string }
    category: string
    'thread-id': string
    'interruption-level': 'active' | 'time-sensitive'
  }
  const sa = payload.sa as {
    kind: string
    chatId: string | null
    workspaceId: string | null
    approvalId: string | null
    ask?: PushAsk
  }
  return {
    title: aps.alert.title,
    subtitle: aps.alert.subtitle,
    body: aps.alert.body,
    category: aps.category,
    threadId: aps['thread-id'],
    interruption: aps['interruption-level'],
    kind: sa.kind,
    chatId: sa.chatId,
    workspaceId: sa.workspaceId,
    approvalId: sa.approvalId,
    ...(sa.ask ? { ask: sa.ask } : {})
  }
}

/**
 * What actually goes to the relay for one phone: a neutral alert in the clear,
 * the real content sealed with that phone's push key, and a collapse id that
 * is a keyed hash of the chat or approval id rather than the id itself. The
 * relay and Apple see only this.
 */
export function sealPushFor(
  plain: { payload: Record<string, unknown>; collapseId: string },
  key: Buffer,
  machineId: string
): { payload: Record<string, unknown>; collapseId: string } {
  return {
    payload: encryptedPayload(sealPush(key, machineId, pushContent(plain.payload))),
    collapseId: opaqueCollapseId(key, plain.collapseId)
  }
}

/**
 * Which devices should hear about this event: paired, with a push token, not
 * currently on screen, and the user hasn't turned that kind of banner off.
 */
export function pushTargets(
  kind: PushKind,
  activeDeviceIds: Set<string>
): { deviceId: string; token: string; env: 'production' | 'sandbox' }[] {
  // A test goes to the one phone that asked for it, even while it's on screen.
  if (kind === 'test') return []
  if (kind === 'done' && !notifyPrefs.done) return []
  if (kind !== 'done' && !notifyPrefs.needsYou) return []
  return devicesWithPush()
    .filter((d) => !activeDeviceIds.has(d.id) && d.pushToken)
    .map((d) => ({ deviceId: d.id, token: d.pushToken!, env: d.pushEnv }))
}

/** The one phone a "Test notification" button points at, if it can be pushed to. */
export function testPushTarget(
  deviceId: string
): { deviceId: string; token: string; env: 'production' | 'sandbox' } | null {
  const d = devicesWithPush().find((x) => x.id === deviceId)
  return d?.pushToken ? { deviceId: d.id, token: d.pushToken, env: d.pushEnv } : null
}
