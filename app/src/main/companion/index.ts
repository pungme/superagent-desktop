import { openMacAsks } from './mac-asks-live'
import type { WireMacAsk } from '../../shared/mac-asks'
import { app, Notification, ipcMain, powerMonitor, powerSaveBlocker, shell } from 'electron'
import { onPhoneAllowedMac, setPhonePairedProbe } from '../hooks'
import { RelayClient } from './relay-client'
import { companionNetworkAllowed, isolatedCompanion } from './network-policy'
import { startPlusCheckout } from './plus'
import type { RelayUsage } from '../../shared/relay-usage'
import { connLog } from './conn-log'
import { answersSecurely, secureCard, secureCardEnded, setSecureNotices } from './secure-approvals'
import { registerPairingIpc } from '../remote-control/guarded-ipc'
import { ClientConn } from './session'
import { DirectServer, type DirectOpen } from './direct-server'
import { logBus, record, eventsAfter } from './log'
import { draftBus } from '../drafts'
import { keepAwakeSetting, shouldStayAwake } from './keep-awake'
import { browserBus, type BrowserPaneState } from '../browser'
import { simBus, deviceLabel } from '../simulator'
import { hookBus } from '../hooks'
import { agentPidsOf, listSessions, findSessionByChat, suggestTitle } from '../agent'
import {
  kvGet,
  kvSet,
  getChatIdBySession,
  getChat,
  getChatProvider,
  getWorkspace,
  setChatTitle,
  isIncognitoChat,
  tailChatEvents,
  getDb,
  watchKv
} from '../store'
import { DEFAULT_PROVIDER, PROVIDER_LABEL, type AgentProvider } from '../../shared/agent-provider'
import { broadcastToWindows } from '../util'
import { watchBattery } from './battery'
import { promptLibraryBus } from '../prompt-library'
import { libraryRev } from './library-rpc'
import { chatHistoryBus } from '../chat-history-bus'
import { listSaved, noteSavedKey, savedPromptsBus } from '../saved-prompts'
import { DIRECT_VERSION } from './direct-crypto'
import { devicePushKey, directPhones, listDevices, removeDevice } from './devices'
import {
  startPairing,
  pendingPairing,
  cancelPairing,
  decidePairing,
  state as pairingState,
  pairingBus
} from './pairing'
import { watchStatuses, effectiveStatus } from './status'
import { startReaper } from './reaper'
import { startWorkActivity, workActivityCards, workActivityLeaving, workActivityRevoked } from './work-activity-live'
import {
  composePush,
  macOnlyPushDue,
  pushTargets,
  sealPushFor,
  testPushTarget,
  type PushKind
} from './push'
import { prettyHostname } from './pairing'
import { EventEmitter } from 'events'
import { loadedMachineId, machineId } from './identity'
import { listChats, listTree, registerResendWithoutWindow } from './rpc'
import { loopsBus } from '../loops'
import { bindRemoteTransport } from '../remote-control'
import type { WireBulkEvent, WireEvent, WireBrowser } from '../../shared/companion-protocol'
import { bulkTitle } from '../../shared/conductor-bulk-delete'
import { describeApproval } from '../../shared/approval-words'
import { loginPhoneNotice } from '../../shared/logins'
import { KEY_PHONE_LINE, KEY_USE_PHONE_LINE } from '../../shared/keys'
import { isWakeNotice, quietReply } from '../../shared/quiet-turns'
import { isSystemNotice } from '../../shared/system-notice'
import { turnMoment, type ChatRole, type PushAsk } from '../../shared/push-digest'
import { afterLastReply } from '../../shared/conductor-state'
import { createPushDigest, digestSender } from './push-digest'
import { dropNotice, markDelivered, takeNotice } from '../push-intent'
import { isIncognitoSession } from '../incognito-ids'
import { conductorOfMain, conductorOfWorker, getConductor } from '../conductor-store'

/**
 * Wires the companion together: one relay connection, one ClientConn per
 * phone, fan-out from the event log and hook server, Settings IPC, and the
 * keep-awake rule (never let the Mac nap while a phone is watching).
 */

export const DEFAULT_RELAY = 'wss://superagent-relay.superagent-relay.workers.dev'

/** 'state' whenever companionState() changed — the tray listens here. */
export const companionBus = new EventEmitter()
const RELAY_KEY = 'companion.relay'

const networkAllowed = (): boolean => companionNetworkAllowed(app.isPackaged, process.env)
const isolated = (): boolean => isolatedCompanion(app.isPackaged, process.env)
// Also checked at the socket boundary, including timer retries, kicks and restarts.
const relay = new RelayClient(() => networkAllowed())
/** How long a phone kept from our previous link has to say hello before it is asked to reconnect. */
const RESUMED_HELLO_MS = 3000
const conns = new Map<string, ClientConn>()

/** The same-Wi-Fi link (direct-server.ts), up only while directWanted(). */
const direct = new DirectServer({
  machineId,
  phones: () => directPhones(),
  savedPort: () => Number(kvGet(DIRECT_PORT_KEY)) || 0,
  savePort: (port) => kvSet(DIRECT_PORT_KEY, String(port)),
  changed: () => {
    for (const c of conns.values()) offerDirect(c)
  }
})
const DIRECT_PORT_KEY = 'companion.direct.port'
/** Settings → Phone, "Connect directly on the same Wi-Fi". On unless switched off here. */
const DIRECT_ON_KEY = 'companion.direct.on'
const directOn = (): boolean => kvGet(DIRECT_ON_KEY) !== '0'
/** Phones whose app can use the direct link, as their hello said. */
const DIRECT_PHONES_KEY = 'companion.direct.phones'

function directCapable(): string[] {
  try {
    const ids = JSON.parse(kvGet(DIRECT_PHONES_KEY) || '[]') as unknown
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/**
 * Listen only while a paired phone's app can use it: nobody without such a phone ever has the
 * port open. Mac only for now (Windows asks about its firewall the moment anything listens).
 */
function directWanted(): boolean {
  if (!networkAllowed() || process.platform !== 'darwin' || !relayUp || !directOn()) return false
  const paired = new Set(listDevices().map((d) => d.id))
  return directCapable().some((id) => paired.has(id))
}

let directUp = false
function syncDirect(): void {
  const want = directWanted()
  if (want === directUp) return
  directUp = want
  if (want) {
    void direct.start().then(() => {
      if (direct.offer) connLog(`same Wi-Fi: listening on ${direct.offer.hosts.length} address(es)`)
    })
  } else {
    direct.stop()
    connLog('same Wi-Fi: stopped listening')
    // Those on the relay stop trying the address they were given.
    for (const c of conns.values()) if (!c.direct) offerDirect(c)
  }
}

/** Tell a phone where to find us on its own network; it decides whether that is where it is. */
function offerDirect(c: ClientConn): void {
  if (!c.authenticated || !c.takesDirect) return
  c.send({ t: 'direct', ...(direct.offer ?? { v: DIRECT_VERSION, port: 0, hosts: [] }) })
}

/**
 * A phone said hello: its app may be the first here that can use the direct link, or no longer one
 * that can (an older version was put back). Before a hello (just paired) nothing is known.
 */
function notePhone(c: ClientConn): void {
  if (c.takesDirect === null || !c.deviceId) return
  const paired = new Set(listDevices().map((d) => d.id))
  const known = directCapable()
  const now = known.filter((id) => paired.has(id) && id !== c.deviceId)
  if (c.takesDirect) now.push(c.deviceId)
  if (now.length !== known.length || now.some((id) => !known.includes(id)))
    kvSet(DIRECT_PHONES_KEY, JSON.stringify(now))
  syncDirect()
  // Switched off: said too, so a phone that kept an address from before lets go of it.
  if (direct.offer || !directWanted()) offerDirect(c) // else `changed` tells it, once we listen
}
let blockerId: number | null = null

export function relayUrl(): string {
  // COVE_RELAY_URL: dev/test override (a local relay), never persisted.
  return process.env.COVE_RELAY_URL || kvGet(RELAY_KEY) || DEFAULT_RELAY
}

export function startCompanion(): void {
  registerResendWithoutWindow()
  // Remote control sends its frames, and asks who is still there, through here.
  bindRemoteTransport({
    send: (connId, frame) => conns.get(connId)?.send(frame),
    pushAll: (wire) => {
      for (const c of conns.values())
        if (c.authenticated) c.send({ t: 'remote', remote: wire(c.id) })
    },
    alive: (connId) => !!conns.get(connId)?.authenticated,
    backlog: (connId) => conns.get(connId)?.backlog ?? 0,
    direct: (connId) => !!conns.get(connId)?.direct
  })
  // The phone shows the Mac's splits: tell it when they change (it asks again
  // whenever the chat list is pushed).
  watchKv((key) => {
    if (key === 'cove.splits') schedulePushChats()
    noteSavedKey(key)
  })
  // Save for later: every phone hears a chat's new list.
  savedPromptsBus.on('changed', (chatId: string) => {
    if (isIncognitoChat(chatId)) return
    const prompts = listSaved(chatId)
    for (const c of conns.values()) if (c.authenticated) c.send({ t: 'saved', chatId, prompts })
  })
  chatHistoryBus.on('changed', (chatId: string) => {
    // An incognito chat is not on the phone: not even its id goes there.
    if (isIncognitoChat(chatId)) return
    for (const c of conns.values()) if (c.authenticated && c.fullPhone) c.send({ t: 'history', chatId })
  })
  // The prompt library: a phone that shows it hears that there is a new version, and asks for it.
  let telling: NodeJS.Timeout | null = null
  promptLibraryBus.on('changed', () => {
    telling ??= setTimeout(() => {
      telling = null
      const phones = [...conns.values()].filter((c) => c.authenticated && c.takesPrompts)
      if (!phones.length) return
      const rev = libraryRev()
      for (const c of phones) c.send({ t: 'prompts', rev })
    }, 250)
  })
  watchStatuses()
  startWorkActivity(
    (p) => relay.push({ ...p }),
    (linked) => relay.on('state', ({ state }) => state === 'connected' && linked()),
    (device) => [...conns.values()].some((c) => c.presenceActive && c.deviceId === device),
    () => new Map(listSessions().flatMap(({ chatId }) => (chatId ? [[chatId, agentPidsOf(chatId)] as const] : [])))
  )
  startReaper()
  // A phone, after its Face ID, let an agent use this Mac: say so here.
  onPhoneAllowedMac(() => {
    if (Notification.isSupported())
      new Notification({
        title: 'Your phone let Claude use this Mac',
        body: 'It can see the screen and use the mouse and keyboard. ⌥Esc stops it at any time.'
      }).show()
  })
  setPhonePairedProbe(() => listDevices().length > 0)
  // What a phone allowed, and a phone that can from now on, are said on the Mac's own screen.
  setSecureNotices({
    allowed: (what) => {
      if (Notification.isSupported())
        new Notification({
          title: what === 'key' ? 'Your phone allowed the use of a key' : 'Your phone allowed a sign-in',
          body: 'Once, after Face ID or its passcode. The line in the chat says what for.'
        }).show()
    },
    enrolled: (deviceId) => {
      const name = listDevices().find((d) => d.id === deviceId)?.name ?? 'Your phone'
      if (Notification.isSupported())
        new Notification({
          title: `${name} can now answer for keys and logins`,
          body: 'Each time only after Face ID, Touch ID or its passcode. Not your device? Remove it in Settings → Phone.'
        }).show()
    }
  })
  // The Mac's battery, told to every phone when it changes.
  watchBattery(
    () => [...conns.values()].filter((c) => c.authenticated).length + workActivityCards(),
    (battery) => {
      for (const c of conns.values()) if (c.authenticated) c.send({ t: 'battery', battery })
    }
  )

  relay.on('open', ({ conn, resumed }: { conn: string; resumed?: boolean }) => {
    connLog(`conn ${conn}: phone attached${resumed ? ' (kept from our previous link)' : ''}`)
    // A phone kept from our previous link (see RESUMED_WINDOW_MS) waits for
    // replies that will never open for it, and sends nothing until its next
    // ping, up to 25 s away. If it has not said hello by now it is one of
    // those: ask it to reconnect. A phone that is really arriving says hello
    // in a round trip; one of ours that speaks first with anything else is
    // closed by ClientConn itself.
    if (resumed)
      setTimeout(() => {
        const c = conns.get(conn)
        if (c && !c.heard) {
          connLog(`conn ${conn}: silent since our link came back: asked to reconnect`)
          c.close()
        }
      }, RESUMED_HELLO_MS)
    conns.set(
      conn,
      new ClientConn(
        conn,
        relay,
        (c) => {
          notePhone(c)
          if (c.takesBulkDelete && bulkState) c.send({ t: 'bulkDelete', event: bulkState() })
          if (c.takesMacAsks) c.send({ t: 'macAsks', asks: openMacAsks() })
          updateKeepAwake()
          broadcastState()
        },
        (c) => {
          conns.delete(c.id)
          updateKeepAwake()
          broadcastState()
        },
        resumed === true
      )
    )
  })
  const heard = ({ conn, data }: { conn: string; data: string }): void => {
    const c = conns.get(conn)
    // A throw in here (the keychain, the store) left the phone waiting for an answer that never
    // came. Say so and let it go: it reconnects.
    c?.receive(data).catch((e: Error) => {
      connLog(`conn ${conn}: ${e.name}: ${e.message}; closed`)
      c.close()
    })
  }
  relay.on('msg', heard)
  const gone = ({ conn }: { conn: string }): void => {
    if (conns.has(conn)) connLog(`conn ${conn}: phone left`)
    conns.get(conn)?.dispose()
    conns.delete(conn)
  }
  relay.on('close', gone)
  relay.on('disconnected', () => {
    // A phone on the same Wi-Fi is not the relay's to lose.
    const lost = [...conns.values()].filter((c) => !c.direct)
    connLog(`relay link lost (${relay.lastError || 'closed'}); ${lost.length} phone(s) dropped`)
    for (const c of lost) {
      c.dispose()
      conns.delete(c.id)
    }
    updateKeepAwake()
  })
  direct.on('open', (o: DirectOpen) => {
    connLog(`conn ${o.conn}: ${o.deviceId} on the same Wi-Fi`)
    conns.set(
      o.conn,
      new ClientConn(
        o.conn,
        o.link,
        (c) => {
          notePhone(c)
          if (c.takesBulkDelete && bulkState) c.send({ t: 'bulkDelete', event: bulkState() })
          if (c.takesMacAsks) c.send({ t: 'macAsks', asks: openMacAsks() })
          updateKeepAwake()
          broadcastState()
        },
        (c) => {
          conns.delete(c.id)
          updateKeepAwake()
          broadcastState()
        },
        false,
        o
      )
    )
  })
  direct.on('msg', heard)
  direct.on('close', gone)
  relay.on('state', ({ state }: { state: string }) =>
    connLog(
      `relay ${state}${state !== 'connected' && relay.lastError ? `: ${relay.lastError}` : ''}`
    )
  )
  relay.on('state', broadcastState)
  // Once a megabyte, so this is not a busy event.
  relay.on('usage', broadcastState)

  /** Whether each chat's running turn was started by a Superagent wake-up (heartbeat, watch). */
  const wakeTurn = new Map<string, boolean>()
  // Fan-out: every phone subscribed to a chat hears its events.
  logBus.on('event', ({ event }: { event: WireEvent }) => {
    if (event.data.kind === 'user') {
      wakeTurn.set(event.chatId, isWakeNotice(event.data))
      // A new turn: a notice of the turn before is no longer news.
      dropNotice(event.chatId)
      // The person wrote here: what this chat asked or said is answered.
      if (!isSystemNotice(event.data)) pushDigest.answered(event.chatId)
    }
    for (const c of conns.values())
      if (c.authenticated && c.subs.has(event.chatId)) {
        if (c.replaying(event.chatId)) c.heldBack(event)
        else c.send({ t: 'event', event })
      }
    // A chat's first event makes it "live"/renames it — keep the list fresh.
    if (event.data.kind === 'session' || event.data.kind === 'turn_end') schedulePushChats()
    if (event.data.kind === 'turn_end') void nameIfNeeded(event.chatId)
  })
  // Every phone, watching or not: each keeps a copy of chats it has opened.
  logBus.on('reset', ({ chatId }: { chatId: string }) => {
    for (const c of conns.values()) if (c.authenticated) c.send({ t: 'reset', chatId })
  })
  // A draft goes to phones with that chat open; the rest get it on opening it.
  draftBus.on('changed', (d: { chatId: string; text: string; origin: unknown }) => {
    for (const c of conns.values())
      if (c !== d.origin && c.authenticated && c.subs.has(d.chatId))
        c.send({ t: 'draft', chatId: d.chatId, text: d.text })
  })
  logBus.on('delta', ({ chatId, text }: { chatId: string; text: string }) => {
    for (const c of conns.values())
      if (c.authenticated && c.subs.has(chatId)) c.send({ t: 'delta', chatId, text })
  })
  // What each conversation has open in the browser: the phone puts the page
  // above its chat, so it needs to hear the same state the window's omnibar does.
  // A conversation's simulator, the same way its browser is mirrored.
  simBus.on('changed', async ({ chatId, udid, open }) => {
    const simulator = { chatId, open, udid, device: open ? await deviceLabel(udid) : '' }
    for (const c of conns.values()) if (c.authenticated) c.send({ t: 'simulator', simulator })
  })
  browserBus.on(
    'state',
    ({ paneId, state }: { paneId: string; state: BrowserPaneState | null }) => {
      const browser = wireBrowser(paneId, state)
      if (!browser) return
      for (const c of conns.values()) if (c.authenticated) c.send({ t: 'browser', browser })
    }
  )

  // A turn starting or ending in any chat: the project's status and each
  // chat's `live` flag follow it (see log.ts — this is what the desktop's own
  // spinner means by working; the claude process stays alive between turns).
  logBus.on('busy', ({ workspaceId }: { chatId: string; workspaceId?: string }) => {
    if (workspaceId) {
      const status = effectiveStatus(workspaceId)
      for (const c of conns.values())
        if (c.authenticated) c.send({ t: 'status', workspaceId, status })
    }
    schedulePushChats()
    updateKeepAwake()
  })
  // A /loop starting, stopping or counting a round: each chat carries its loop.
  loopsBus.on('changed', () => schedulePushChats())
  hookBus.on(
    'event',
    (e: {
      workspaceId: string
      event: string
      status?: 'idle' | 'working' | 'needs-you'
      sessionId?: string
      detail?: string
    }) => {
      if (!e.workspaceId || !e.status) return
      for (const c of conns.values())
        if (c.authenticated) c.send({ t: 'status', workspaceId: e.workspaceId, status: e.status })
      updateKeepAwake()
      const chatId = e.sessionId ? chatForSession(e.sessionId) : undefined
      // A turn end is a push only when it is worth the person's attention, and a project's burst
      // is one push (shared/push-digest.ts). The Notification hook no longer pushes: it only ever
      // announced a permission prompt, which pushes as its own approval with Approve / Deny.
      if (e.event === 'Stop' && chatId) {
        const quiet = quietReply(e.detail ?? '', wakeTurn.get(chatId) === true)
        const ws = e.workspaceId
        // A beat later, so the turn's last reply and its agent_status call are in the log.
        // The agent's own notify_person call of this turn, taken now (a new message drops it).
        const notice = takeNotice(chatId)
        setTimeout(() => noteTurnEnd(ws, chatId, quiet, notice), 1_500)
      }
    }
  )
  // Approvals become log events, so a phone sees them live or on catch-up.
  const approvalChats = new Map<string, string>()
  /** When each conversation's phone was last told of a Mac-only question. */
  const macOnlyPushedAt = new Map<string, number>()
  hookBus.on(
    'approval',
    (a: {
      requestId: string
      workspaceId: string
      sessionId: string
      toolName: string
      preview: string
      kind?: 'guardrail' | 'permission' | 'handoff' | 'browser' | 'login' | 'key'
      again?: boolean
      macOnly?: boolean
      card?: { note: string; says: string }
      why?: string
      expiresAt: number
    }) => {
      const chatId = chatForSession(a.sessionId)
      // An incognito chat's is answered on this Mac. By its session too: a chat just deleted has no row to find.
      if (isIncognitoSession(a.sessionId) || (chatId && isIncognitoChat(chatId))) return
      // A key box (keys.ts): the phone hears that one is open, and nothing else. No key is ever typed there.
      if (a.kind === 'key') {
        if (a.again) return
        if (chatId) record(chatId, { kind: 'notice', text: `${KEY_PHONE_LINE}. ${a.preview}.` })
        notifyPhones('approval', { workspaceId: a.workspaceId, chatId, detail: a.preview, login: true, line: KEY_PHONE_LINE })
        return
      }
      // Use of a key or a saved login: a line that says to answer on the Mac, with the whole card in
      // it (`ask`) for a phone that can answer it after Face ID. An older one draws the line alone.
      if (a.kind === 'login') {
        const line = a.toolName.endsWith('__run_with_key') ? KEY_USE_PHONE_LINE : undefined
        const ask = chatId ? secureCard({ ...a, chatId }) : null
        if (chatId) {
          approvalChats.set(a.requestId, chatId)
          record(chatId, {
            kind: 'notice',
            text: line ? `${line}. ${describeApproval(a.preview, a.toolName).line}` : loginPhoneNotice(a.preview),
            ...(ask ? { ask } : {})
          })
        }
        notifyPhones('approval', {
          workspaceId: a.workspaceId,
          chatId,
          detail: line ? describeApproval(a.preview, a.toolName).line : a.preview,
          login: true,
          ...(line ? { line } : {}),
          // Its id, so the tap opens this request and no other. The push has no button that answers.
          ...(ask ? { secure: ask.what, approvalId: a.requestId } : {})
        })
        return
      }
      // A browser handoff's preview is its reason, not a tool call: leave it as it is.
      const words =
        a.kind === 'browser' || a.kind === 'handoff' ? null : describeApproval(a.preview, a.toolName)
      if (chatId) {
        approvalChats.set(a.requestId, chatId)
        record(chatId, {
          kind: 'approval',
          id: a.requestId,
          toolName: a.toolName,
          preview: a.preview,
          ...(words ? { line: words.line, ...(words.risk ? { risk: words.risk } : {}) } : {}),
          approvalKind: a.kind ?? 'guardrail',
          ...(a.why ? { why: a.why } : {}),
          expiresAt: a.expiresAt
        })
      }
      // A run of Mac-only questions (each step of computer use, say) is one
      // thing to the phone, not a buzz apiece.
      const key = chatId ?? a.sessionId
      if (a.macOnly) {
        const now = Date.now()
        if (!macOnlyPushDue(macOnlyPushedAt.get(key), now)) return
        macOnlyPushedAt.set(key, now)
      }
      notifyPhones('approval', {
        workspaceId: a.workspaceId,
        chatId,
        approvalId: a.requestId,
        // The plain line first, so the notification says what it is about before it is cut.
        detail: words ? `${words.line}${words.risk ? ` · careful: ${words.risk}` : ''}` : a.preview,
        macOnly: a.macOnly
      })
    }
  )
  hookBus.on(
    'approval-end',
    (e: {
      requestId: string
      outcome: 'approved' | 'denied' | 'expired'
      by: 'desktop' | 'ios'
      again?: boolean
    }) => {
      const chatId = approvalChats.get(e.requestId)
      secureCardEnded(e.requestId)
      approvalChats.delete(e.requestId)
      if (chatId)
        record(chatId, {
          kind: 'approval_end',
          id: e.requestId,
          outcome: e.outcome,
          by: e.by,
          ...(e.again ? { again: true } : {})
        })
    }
  )
  pairingBus.on('changed', broadcastState)
  pairingBus.on('request', broadcastState)

  // Sleep/wake and network changes: reconnect promptly instead of waiting out a backoff.
  powerMonitor.on('resume', () => {
    if (!networkAllowed()) return
    connLog('mac woke: redialling the relay')
    void direct.refresh()
    relay.kick()
  })
  powerMonitor.on('unlock-screen', () => {
    if (!networkAllowed()) return
    connLog('screen unlocked: redialling the relay')
    relay.kick()
  })

  // The relay is only dialled when there is a phone to talk to. Pairing
  // starting, finishing, expiring, and a phone being revoked all pass through
  // here, so the connection follows the answer to "is a phone involved?".
  pairingBus.on('changed', syncRelay)
  syncRelay()
}

/** A phone is paired, or one is being paired right now. */
function relayWanted(): boolean {
  return listDevices().length > 0 || pendingPairing() !== null
}

let relayUp = false
/**
 * Bring the relay connection in line with whether a phone is involved. An
 * install that never pairs a phone never opens a socket, never announces its
 * machine id, and never occupies a room on the relay — the companion costs
 * nothing until it is used. Idempotent, so it can be called on every change.
 */
function syncRelay(): void {
  const want = networkAllowed() && relayWanted()
  if (want && !relayUp) {
    relayUp = true
    relay.start(relayUrl())
  } else if (!want && relayUp) {
    relayUp = false
    relay.stop()
    broadcastState()
  }
  syncDirect()
}

/** Remove a paired phone: its connections end now, by whichever way it came, and it cannot come back. */
export function revokePhone(id: string): void {
  removeDevice(id)
  workActivityRevoked(id)
  for (const c of [...conns.values()]) if (c.deviceId === id) c.close()
  direct.recheck()
  syncRelay()
  broadcastState()
}

export function stopCompanion(): void {
  workActivityLeaving()
  relayUp = false
  relay.stop()
  directUp = false
  direct.stop()
  for (const c of conns.values()) c.dispose()
  conns.clear()
  updateKeepAwake()
}

/**
 * Which chat a claude session id belongs to. Live sessions know directly; a
 * resumed session is found through the chat row that recorded it.
 */
function chatForSession(sessionId: string): string | undefined {
  const byRow = getChatIdBySession(sessionId)
  if (byRow) return byRow
  // The computer tools ask under the chat's own id, not an agent session's
  // (mcp.ts gives them `chatId ?? paneId`). Taken as it is, or the question
  // never became a log event: the dot and the phone never saw it, and a
  // request made from the dot sat on "Looking at the screen" until it timed
  // out, with the Allow only in a window that was closed.
  if (getChat(sessionId)) return sessionId
  // A brand-new session hasn't been written to its chat row yet — but the
  // session/init event already went into the log, so the chat is findable.
  for (const s of listSessions()) {
    if (s.chatId && findSessionByChat(s.chatId)?.id === s.id) {
      // Best effort: only one running session means it's this one.
      if (listSessions().length === 1) return s.chatId
    }
  }
  return undefined
}

/**
 * A conversation the phone started has no window to name it. After its first
 * turn, ask the agent for a title the way the desktop chat does, then tell
 * both the phones and the sidebar.
 */
const naming = new Set<string>()
async function nameIfNeeded(chatId: string): Promise<void> {
  const chat = getChat(chatId)
  if (!chat || chat.title || naming.has(chatId)) return
  const session = findSessionByChat(chatId)
  if (session?.owned) return // the window names its own chats
  naming.add(chatId)
  try {
    const ws = getWorkspace(chat.workspaceId)
    const { events } = eventsAfter(chatId, 0)
    const excerpt = events
      .flatMap((e) =>
        e.data.kind === 'user'
          ? [`User: ${e.data.text}`]
          : e.data.kind === 'assistant'
            ? [`Assistant: ${e.data.text}`]
            : []
      )
      .join('\n')
      .slice(0, 1200)
    if (!excerpt) return
    const title = await suggestTitle(chat.cwd ?? ws?.path ?? '', excerpt, undefined, chatId)
    if (!title || getChat(chatId)?.title) return
    setChatTitle(chatId, title)
    broadcastToWindows('projects:changed')
    pushChats()
  } finally {
    naming.delete(chatId)
  }
}

let pushChatsTimer: ReturnType<typeof setTimeout> | null = null

/** The project list to every phone, after a name or icon changed (main/project-look-ipc.ts). */
export function pushTree(): void {
  if (![...conns.values()].some((c) => c.authenticated)) return
  const tree = listTree()
  for (const c of conns.values()) if (c.authenticated) c.send({ t: 'tree', tree })
}

export function pushChats(): void {
  if (pushChatsTimer) {
    clearTimeout(pushChatsTimer)
    pushChatsTimer = null
  }
  // listChats reads every conversation and its preview — not worth doing for
  // nobody.
  if (![...conns.values()].some((c) => c.authenticated)) return
  const chats = listChats()
  for (const c of conns.values()) if (c.authenticated) c.send({ t: 'chats', chats })
}

/**
 * The same push, coalesced — for the agent-driven paths only. Every turn
 * starting or ending in ANY conversation used to resend the whole list, and a
 * turn end did it twice (its `busy` flip and its `turn_end` event), so a
 * handful of sessions working at once kept the phone decoding and redrawing
 * its entire sidebar several times a second. A user's own action (create,
 * rename, pin, delete) still calls pushChats directly: the phone opens a chat
 * it just created by looking it up in the list, so that push must land before
 * the RPC's answer does.
 */
function schedulePushChats(): void {
  if (pushChatsTimer) return
  pushChatsTimer = setTimeout(pushChats, 400)
}

/**
 * The agent asked to show a file (`open_file`). The Mac opens it in its own
 * viewer; this tells any watching phone to do the same, so following along on
 * the phone shows what following along on the Mac shows.
 */
export function pushOpenFile(workspaceId: string, path: string, chatId: string | null): void {
  if (chatId && isIncognitoChat(chatId)) return
  for (const c of conns.values()) {
    if (c.authenticated) c.send({ t: 'openFile', workspaceId, path, chatId })
  }
}

/** The Mac's clean-up questions to every phone that can show them (mac-asks.ts). */
export function tellMacAsks(asks: WireMacAsk[]): void {
  for (const c of conns.values()) if (c.authenticated && c.takesMacAsks) c.send({ t: 'macAsks', asks })
}

let bulkState: (() => WireBulkEvent) | null = null
/** Questions a push told of, and the Conductor chat each push was for. */
const bulkPushed = new Map<string, string>()

/**
 * "Delete 31 closed agents?" on the phone (conductor-bulk-asks.ts): `state` is what is open, sent to
 * a phone when it connects; the function returned tells every phone what changes. A question the
 * Conductor raised is also a push: the person may be away from the Mac, which is when it matters.
 */
export function linkBulkDelete(state: () => WireBulkEvent): (e: WireBulkEvent) => void {
  bulkState = state
  return (event) => {
    for (const c of conns.values())
      if (c.authenticated && c.takesBulkDelete) c.send({ t: 'bulkDelete', event })
    if (event.type === 'ask' && event.ask.by === 'agent') {
      const { items, filter, workspaceId, requestId } = event.ask
      const chatId = getConductor(getDb(), workspaceId)?.chatId
      if (!chatId) return
      const n = items.filter((i) => i.outcome !== 'refuse').length
      const line = items.length === 1 ? `Delete ${items[0].title}?` : bulkTitle(n, { kind: filter })
      bulkPushed.set(requestId, chatId)
      pushDigest.note(workspaceId, { kind: 'ask', chatId, line, at: Date.now() })
    } else if (event.type === 'settled') {
      const chatId = bulkPushed.get(event.requestId)
      bulkPushed.delete(event.requestId)
      if (chatId) pushDigest.answered(chatId)
    }
  }
}

/**
 * Stay awake while a phone is connected, or while any agent is working and a
 * phone is paired (it may be waiting on the result). Release otherwise.
 */
const KEEP_AWAKE_KEY = 'companion.keepAwakeAlways'
/** Settings → Phone. On unless this Mac was told otherwise; see ./keep-awake. */
export function keepAwakeAlways(): boolean {
  return keepAwakeSetting(kvGet(KEEP_AWAKE_KEY))
}

function updateKeepAwake(): void {
  const paired = listDevices().length > 0
  const want = shouldStayAwake({
    phoneConnected: [...conns.values()].some((c) => c.authenticated),
    working: paired && listSessions().length > 0,
    paired,
    always: keepAwakeAlways()
  })
  if (want && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension')
  if (!want && blockerId !== null) {
    powerSaveBlocker.stop(blockerId)
    blockerId = null
  }
}

export interface CompanionState {
  machineId: string
  relay: {
    url: string
    state: string
    error: string
    /** Today's bytes against the relay's daily ceiling; null before it says. */
    usage: RelayUsage | null
  }
  devices: ReturnType<typeof listDevices>
  connected: string[]
  pairing: ReturnType<typeof pairingState>
  keepAwake: boolean
  keepAwakeAlways: boolean
  /** The same-Wi-Fi switch; null where this Mac cannot do it (Windows for now). */
  directOn: boolean | null
}

export function companionState(): CompanionState {
  return {
    machineId: loadedMachineId(),
    relay: {
      url: relay.relayUrl,
      state: relay.state,
      error: relay.lastError,
      usage: relay.usage
    },
    devices: listDevices(),
    connected: [...conns.values()].filter((c) => c.authenticated).map((c) => c.deviceId!),
    pairing: pairingState(),
    keepAwake: blockerId !== null,
    keepAwakeAlways: keepAwakeAlways(),
    directOn: process.platform === 'darwin' ? directOn() : null
  }
}

/** The Settings switch. Off: nothing listens and phones there go to the relay, at once. */
export function setDirectOn(on: boolean): void {
  kvSet(DIRECT_ON_KEY, on ? '1' : '0')
  syncDirect()
  broadcastState()
}

function broadcastState(): void {
  broadcastToWindows('companion:state', companionState())
  companionBus.emit('state')
}

/**
 * Push a nudge to every paired phone that isn't looking at the app right now.
 * The relay does the APNs call; the Mac never holds the key.
 */
/** The chat's agent, tolerating a chat row that has since gone. */
function safeProvider(chatId: string): AgentProvider {
  try {
    return getChatProvider(chatId)
  } catch {
    return DEFAULT_PROVIDER
  }
}

/** Who a chat is to its project: the Conductor, one of its agents, or a chat on its own. */
function chatRole(chatId: string): ChatRole {
  try {
    const db = getDb()
    if (conductorOfMain(db, chatId)) return 'conductor'
    if (conductorOfWorker(db, chatId)) return 'worker'
  } catch {
    // a chat row that has gone reads as one on its own
  }
  return 'solo'
}

/** One project's push from everything the person has not seen yet (shared/push-digest.ts). */
const pushDigest = createPushDigest({
  send: digestSender({
    notify: (workspaceId, p) =>
      notifyPhones(p.kind, {
        workspaceId,
        chatId: p.chatId,
        digest: { title: p.title, body: p.body, ...(p.ask ? { ask: p.ask } : {}) }
      }),
    // Only news a phone actually got counts as told (push-intent.ts repeat check).
    delivered: (chatId, text) => markDelivered(chatId, text)
  })
})

/** The phone is open: it saw what happened live. */
export function notePhoneSeen(): void {
  pushDigest.seen()
}

/** A chat's turn ended: note it for the project's next push when it is worth one. */
function noteTurnEnd(
  workspaceId: string,
  chatId: string,
  quiet: boolean,
  notice: string | null
): void {
  try {
    // A project's push says several chats' news at once, under one of their ids: never an incognito one's.
    if (isIncognitoChat(chatId)) return
    const role = chatRole(chatId)
    const rows = tailChatEvents(chatId, 80)
    const { reply, after } = afterLastReply(rows)
    if (after === 'a new message') return
    const turn = turnMoment({ role, reply, quiet, notice })
    if (!turn) {
      // A worker its Conductor answered went on without the question: it is no longer open.
      if (role === 'worker' && !quiet) pushDigest.answered(chatId)
      return
    }
    // The question's own time rides with its buttons (the Mac refuses a button once the person
    // wrote after it): the last reply's row.
    const askAt = turn.ask ? [...rows].reverse().find((r) => r.kind === 'assistant')?.ts : undefined
    const m = turn.ask
      ? askAt !== undefined
        ? { ...turn, ask: { ...turn.ask, at: askAt } }
        : { kind: turn.kind, line: turn.line }
      : turn
    // A phone open right now saw the report live; only a question stays until it is answered.
    if (m.kind === 'report' && [...conns.values()].some((c) => c.presenceActive)) return
    const title = role !== 'conductor' ? getChat(chatId)?.title?.trim() : undefined
    pushDigest.note(workspaceId, { ...m, chatId, about: title || undefined, at: Date.now() })
  } catch {
    // a push is a nudge: a chat that cannot be read sends none
  }
}

function notifyPhones(
  kind: PushKind,
  e: {
    workspaceId?: string
    chatId?: string
    approvalId?: string
    detail?: string
    macOnly?: boolean
    login?: boolean
    line?: string
    /** A phone that kept its own key with us can answer this one: its push says so. */
    secure?: 'key' | 'login'
    digest?: { title: string; body: string; ask?: PushAsk }
  }
): boolean {
  // An incognito chat is the Mac's only: no banner says what it asks.
  if (e.chatId && isIncognitoChat(e.chatId)) return false
  const active = new Set(
    [...conns.values()].filter((c) => c.presenceActive && c.deviceId).map((c) => c.deviceId!)
  )
  const targets = pushTargets(kind, active)
  if (!targets.length) return false
  // Name the agent the chat actually runs on, so a Codex turn doesn't arrive on
  // the phone announcing Claude.
  const agent = e.chatId ? PROVIDER_LABEL[safeProvider(e.chatId)] : undefined
  const { secure, ...rest } = e
  const plain = composePush({ kind, machineName: prettyHostname(), agent, ...rest })
  const answerable = secure
    ? composePush({ kind, machineName: prettyHostname(), agent, ...rest, secure })
    : plain
  let sent = false
  for (const t of targets)
    if (sendSealed(t, secure && answersSecurely(t.deviceId) ? answerable : plain)) sent = true
  return sent
}

/**
 * Seal a push for one phone and hand it to the relay. A phone whose key
 * cannot be had gets nothing: a missed banner beats readable text at Apple.
 */
function sendSealed(
  t: { deviceId: string; token: string; env: 'production' | 'sandbox' },
  plain: ReturnType<typeof composePush>,
  collapseSuffix = ''
): boolean {
  if (!networkAllowed()) return false
  let key: Buffer | null
  try {
    key = devicePushKey(t.deviceId)
  } catch {
    key = null
  }
  if (!key) return false
  const { payload, collapseId } = sealPushFor(plain, key, machineId())
  relay.push({ token: t.token, env: t.env, payload, collapseId: collapseId + collapseSuffix })
  return true
}

/**
 * A pane state as the phone sees it. A pane is per conversation
 * (`<workspace>::<chat>`); a bare workspace id belongs to no single chat, so
 * there is nothing to show against.
 */
export function wireBrowser(paneId: string, state: BrowserPaneState | null): WireBrowser | null {
  const [, chatId] = paneId.split('::')
  if (!chatId || chatId === 'routine') return null
  const live = !!state && /^https?:/i.test(state.url)
  return {
    chatId,
    open: live,
    url: live ? state!.url : '',
    title: live ? state!.title : '',
    canGoBack: live ? state!.canGoBack : false,
    canGoForward: live ? state!.canGoForward : false,
    loading: live ? state!.loading : false
  }
}

/**
 * `trusted`: whether an IPC call comes from the app's main window (top frame, never
 * the dot), passed in so this file does not load the windows. Who may pair a phone
 * or remove one is decided only there: a phone with remote control could otherwise
 * be paired or kept by one script in a renderer.
 */
export function registerCompanionIpc(trusted: (e: Electron.IpcMainEvent) => boolean): void {
  ipcMain.handle('companion:state', () => companionState())
  registerPairingIpc(ipcMain, trusted, {
    start: () => {
      if (!networkAllowed()) throw new Error('Phone pairing is disabled in this test copy. Use an explicitly enabled local relay.')
      return startPairing(relayUrl())
    },
    cancel: () => cancelPairing(),
    decide: (accepted) => decidePairing(accepted),
    revoke: revokePhone,
    setDirect: setDirectOn,
    setRelay: (url) => {
      const clean = url.trim().replace(/\/+$/, '')
      kvSet(RELAY_KEY, clean === DEFAULT_RELAY ? '' : clean)
      if (networkAllowed() && relayUp) relay.restart(relayUrl())
      else syncRelay()
      broadcastState()
    }
  })
  // Plus: open Stripe Checkout for this Mac. Returns a message when it can't, never nothing.
  ipcMain.handle('companion:plus-checkout', async () => {
    try {
      if (isolated()) throw new Error('Plus checkout is disabled in test copies.')
      await shell.openExternal(await startPlusCheckout(loadedMachineId()))
      relay.planMayChange()
      return { ok: true as const }
    } catch (e) {
      return { ok: false as const, error: (e as Error).message }
    }
  })
  ipcMain.on('companion:reconnect', () => {
    if (networkAllowed() && relayUp) relay.kick(true)
    else syncRelay()
  })
  ipcMain.on('companion:set-keep-awake', (_e, always: boolean) => {
    kvSet(KEEP_AWAKE_KEY, always ? '1' : '0')
    updateKeepAwake()
    broadcastState()
  })
  // "Test notification": one banner to one phone, so you can see it works
  // before you rely on it. False when that phone never registered for push.
  ipcMain.handle('companion:test-push', (_e, id: string): boolean => {
    const t = testPushTarget(id)
    if (!t) return false
    return sendSealed(t, composePush({ kind: 'test', machineName: prettyHostname() }), ':test')
  })
}
