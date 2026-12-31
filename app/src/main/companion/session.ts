import { packageLevels } from './packages'
import { ByteTally } from './byte-tally'
import { WELCOME_MAX, baseOf, forPhone, planChats, restOf, type ChatsBase } from './chats-delta'
import { app } from 'electron'
import { join } from 'path'
import { stringifyForPhone } from './wire-json'
import { DIRECT_FRAME_MAX, RELAY_FRAME_MAX, fitChats, fitFrame, sealedLength } from './fit-frame'
import { createHash } from 'crypto'
import { Sealer, Opener, aadFor, probe, newToken, DeviceKeys } from './crypto'
import { machineId } from './identity'
import {
  addDevice,
  allDeviceKeys,
  beginRekey,
  commitRekey,
  tokenMatches,
  touchDevice,
  setPushToken
} from './devices'
import { pendingPairing, offerPairing, cancelPairing, prettyHostname } from './pairing'
import { getChat, isIncognitoChat, lastChatEventSeq } from '../store'
import { eventsAfter, logDiverged, tailStart } from './log'
import { PhoneQuiet } from '../../shared/quiet-turns'
import { eventForPhone } from './event-view'
import { draftOf, saveDraft } from '../drafts'
import { savePhoneDiagnostic } from './phone-diagnostics'
import { connLog } from './conn-log'
import { handleMacAskRpc, isMacAskMethod } from './mac-asks-live'
import { handleSecureRpc, isSecureMethod } from './secure-approvals'
import { forFullPhone } from './agents-rpc'
import { handleRpc, listTree, listChats, listSplits } from './rpc'
import { isHistoryMethod } from './history-rpc'
import { openPanes } from '../browser'
import { openAgentPages, phonePage } from '../agent-page'
import { wireBrowser, notePhoneSeen } from './index'
import { noteBattery, readWireBattery } from './battery'
import { openSimulators, deviceLabel } from '../simulator'
import {
  handleRemoteRpc,
  remoteConnGone,
  remoteControlOn,
  remoteHeard,
  remoteWire
} from '../remote-control'
import type { PhoneLink } from './phone-link'
import {
  PROTOCOL_VERSION,
  type ClientFrame,
  type ServerFrame,
  type WireEvent,
  type WireMachine
} from '../../shared/companion-protocol'

/** With this much still unsent on the relay socket, a catch-up waits instead of adding to it. */
const REPLAY_HIGH_WATER = 1024 * 1024
/** And with this many frames waiting their turn on the relay: an answer to a tap is never behind more. */
const REPLAY_QUEUE = 20
/**
 * Streaming text comes a few letters at a time, and one frame each used up the relay's allowance:
 * a catch-up beside it stood still. So a chat's text goes out joined, this often...
 */
const TEXT_EVERY_MS = 100
/** ...less often when many chats and phones stream: all of it together takes this many frames a second. */
const TEXT_PER_SECOND = 30
/** With more than this waiting, text waits too, and goes out joined later. It is never left out. */
const TEXT_QUEUE = 40
/** All a share sheet is told, after its welcome. */
const SEND_ONLY_HEARS: ReadonlySet<ServerFrame['t']> = new Set(['res', 'pong', 'bye'])
/** Chats streaming text now, over every phone. */
let textStreams = 0
/** Asks for one chat's catch-up are counted over this long... */
const REPLAY_WINDOW_MS = 30_000
/** ...and this many of them are answered at once. */
const REPLAY_FREE = 3

/**
 * How long the next catch-up of one chat waits, given how many this phone has
 * asked for lately (this one included).
 *
 * A phone asks again whenever what it is sent does not line up with what it
 * holds, and each ask used to be answered in full, at once: up to ten thousand
 * events. A phone that kept asking was sent the same conversation over and
 * over, faster than the socket could take it. On 2026-10-09 that was 3.4
 * million queued events, 2.4 GB, and main died at the heap ceiling a few
 * minutes after a phone connected. So the first few are free, and a phone
 * that keeps asking is answered less and less often.
 */
export function replayDelay(recent: number): number {
  return recent <= REPLAY_FREE ? 0 : Math.min(15_000, 500 * 2 ** (recent - REPLAY_FREE))
}

interface LiveText {
  /** Not sent yet. */
  text: string
  timer: ReturnType<typeof setTimeout> | null
}

interface Replay {
  after: number
  /** Read from the log and not sent yet. */
  page: WireEvent[]
  timer: ReturnType<typeof setTimeout> | null
}

/**
 * One phone connection through the relay. Starts anonymous: the first frame
 * tells us who it is by which key opens it — the pending pairing's, or a paired
 * device's. From then on everything is sealed both ways.
 */
/** The most events a reconnecting phone is sent to catch up on; behind by more, it starts from the end. */
const CATCH_UP_MAX = 600

export class ClientConn {
  deviceId: string | null = null
  private keys: DeviceKeys | null = null
  private sealer: Sealer | null = null
  private opener: Opener | null = null
  private pairing = false
  /** Takes this phone's pairing offer back when its connection goes before the Mac decides. */
  private withdrawOffer: (() => void) | null = null
  /** `hello` came with this device's token: the key probe alone is not enough for remote control. */
  helloDone = false
  /** Any frame at all has arrived on this connection. */
  heard = false
  readonly subs = new Set<string>()
  presenceActive = false
  private closed = false
  /** Chats being caught up, one job each: a new ask replaces the one running. */
  private replays = new Map<string, Replay>()
  /** Streaming text on its way, by chat. */
  private texts = new Map<string, LiveText>()
  private replayAsks = new Map<string, number[]>()
  /** How Superagent's own notices read on the phone (shared/quiet-turns.ts). */
  private quiet = new PhoneQuiet()

  constructor(
    readonly id: string,
    private relay: PhoneLink,
    private onAuthed: (conn: ClientConn) => void,
    private onClosed: (conn: ClientConn) => void,
    /** Announced right after our link came back: possibly a phone of our previous link. */
    readonly resumed = false,
    /** Same Wi-Fi: who this is and this connection's own keys, from the handshake (direct-server.ts). */
    readonly direct: { deviceId: string; keys: DeviceKeys; next: boolean } | null = null
  ) {
    if (direct) {
      this.bind(direct.keys)
      this.deviceId = direct.deviceId
    }
  }

  get authenticated(): boolean {
    // On the direct link nothing goes out, and nothing is acted on, before `hello` was right.
    if (this.direct && !this.helloDone) return false
    return this.deviceId !== null && !this.pairing
  }

  /** The app itself, signed in and past its hello: not the share sheet's link. */
  get fullPhone(): boolean {
    return this.deviceId !== null && this.helloDone && !this.sendOnly
  }

  /** Bytes this phone's link has not taken yet. */
  get backlog(): number {
    return this.relay.bufferedAmount
  }

  /**
   * The share sheet's link: it sends one thing and leaves. On 2026-12-25 its photo sat unsent, and it
   * said this Mac was offline, while 497 KB of projects and chats it never reads went out ahead of
   * everything through a slow upload.
   */
  private sendOnly = false

  /** The phone's hello said whether it can come straight to us on the same Wi-Fi; null before one. */
  takesDirect: boolean | null = null
  /** Its app has the prompt library, and wants to hear when it changes. */
  /** The phone knows a page in the person's own browser: to look at, not to use (agent-page.ts). */
  takesAgentPage = false
  takesPrompts = false
  /** Whether its app can show and answer the delete confirmation. */
  takesBulkDelete = false
  takesMacAsks = false

  send(frame: ServerFrame): void {
    if (this.closed || !this.sealer) return
    if (this.sendOnly) {
      if (frame.t === 'welcome') frame = { ...frame, tree: [], chats: [] }
      else if (!SEND_ONLY_HEARS.has(frame.t)) return
    }
    // Shortened first, if it must be: the next list is compared with what this phone was really sent.
    if (frame.t === 'welcome' || frame.t === 'chats') {
      frame = { ...frame, chats: forPhone(frame.chats, this.chatsBase) }
      const fit = fitChats(frame, this.frameMax)
      if (fit.note) connLog(`conn ${this.id}: ${fit.note}`)
      frame = fit.frame
    }
    if (frame.t === 'delta') return this.addText(frame.chatId, frame.text)
    if (frame.t === 'browser') {
      // An incognito chat is the Mac's only, and so is what it browses.
      const chat = getChat(frame.browser.chatId)
      if (!chat || chat.incognito === 1) return
      frame = {
        ...frame,
        browser: phonePage(frame.browser, chat.workspaceId, this.takesAgentPage)
      }
    }
    if (frame.t === 'simulator' && isIncognitoChat(frame.simulator.chatId)) return
    // The chat was emptied while it was being caught up: what was read of it is no longer so.
    if (frame.t === 'reset') {
      this.dropText(frame.chatId)
      const job = this.replays.get(frame.chatId)
      if (job) Object.assign(job, { page: [], after: 0 })
    }
    // Superagent's notices go as their one human line; quiet replies and a wake-up turn's steps
    // as `hidden`, never dropped: the phone reads a missing seq as a gap. `hidden` is a kind no
    // phone draws (an older one decodes it as unknown and skips it). shared/quiet-turns.ts.
    if (frame.t === 'event') {
      // The phone puts what was typed so far before the event, and a finished message in its place.
      if (!this.replays.has(frame.event.chatId)) this.flushText(frame.event.chatId)
      frame = { ...frame, event: eventForPhone(this.quiet, frame.event) }
    }
    if (frame.t === 'welcome') {
      this.chatsBase = baseOf(frame.chats, stringifyForPhone)
      this.splitsTold = JSON.stringify(listSplits())
      return this.welcome(frame)
    }
    // The whole chat list is the biggest frame we send and goes out on every agent state change;
    // send only what changed, or nothing when it is the list this phone already holds.
    if (frame.t === 'chats') {
      // The phone asks for the splits after a chat list, so a changed split must not be skipped.
      const splits = JSON.stringify(listSplits())
      const { plan, next } = planChats(
        this.chatsBase,
        frame.chats,
        stringifyForPhone,
        this.chatsDelta,
        splits !== this.splitsTold
      )
      this.splitsTold = splits
      this.chatsBase = next
      if (plan.kind === 'skip') return
      if (plan.kind === 'delta') frame = { t: 'chatsDelta', chats: plan.changed }
    }
    this.write(frame)
  }

  private get frameMax(): number {
    return this.direct ? DIRECT_FRAME_MAX : RELAY_FRAME_MAX
  }

  /**
   * Through the relay a big welcome goes small, and at once behind it what it left out. Every chat is
   * in it all the same: the phone takes the list as all there is, and forgets what is read of the rest.
   */
  private welcome(frame: Extract<ServerFrame, { t: 'welcome' }>): void {
    const small =
      !this.direct && this.chatsDelta && sealedLength(stringifyForPhone(frame)) > WELCOME_MAX
    if (!small) return this.write(frame, true)
    this.write({ ...frame, chats: frame.chats.map((c) => ({ ...c, preview: undefined })) }, true)
    for (const chats of restOf(frame.chats)) this.write({ t: 'chatsDelta', chats })
  }

  /** `first`: ahead of what waits for other phones. */
  private write(frame: ServerFrame, first = false): void {
    if (!this.sealer) return
    // Never more than the way there takes: one message too big ends the link for good, as the phone
    // comes back and asks for the same again (fit-frame.ts).
    const { wires, note } = fitFrame(frame, this.frameMax)
    if (note) connLog(`conn ${this.id}: ${note}`)
    for (const wire of wires) {
      const sealed = this.sealer.seal(wire)
      this.bytes.add(frame.t, sealed.length)
      this.relay.send(this.id, sealed, first)
    }
  }

  /** The chat list this phone holds, to send the next one as what changed. */
  private chatsBase: ChatsBase | null = null
  /** The splits as they were when this phone was last told to ask for them. */
  private splitsTold = '[]'
  /** The phone said it understands `chatsDelta`. */
  private chatsDelta = false
  /** What this phone's link cost the relay since the last log line, by frame kind. */
  readonly bytes = new ByteTally((line) => connLog(`conn ${this.id}: sent ${line}`))

  /** `flush`: a `bye` was just sent, let it out. A phone being removed gets nothing more. */
  close(flush = false): void {
    if (this.closed) return
    this.closed = true
    this.withdrawOffer?.()
    this.stopReplays()
    this.stopTexts()
    remoteConnGone(this.id)
    this.relay.closeConn(this.id, flush)
    this.onClosed(this)
  }

  /**
   * Whether this chat is still being caught up. Its live events are held back
   * until it is: the catch-up reads them from the log in order, and one sent
   * ahead of it would read as a gap on the phone and start the catch-up again.
   */
  replaying(chatId: string): boolean {
    return this.replays.has(chatId)
  }

  /** Streaming text of a chat: at once when it is the first in a while, else joined with the next. */
  private addText(chatId: string, text: string): void {
    const live = this.texts.get(chatId)
    if (live) {
      live.text += text
      return
    }
    const fresh: LiveText = { text, timer: null }
    this.texts.set(chatId, fresh)
    textStreams++
    this.tickText(chatId, fresh)
  }

  private tickText(chatId: string, live: LiveText): void {
    if (!live.text) return this.dropText(chatId)
    // Not during the chat's own catch-up: the older messages of it would wipe the text.
    if (
      !this.replays.has(chatId) &&
      this.relay.queued <= TEXT_QUEUE &&
      this.relay.bufferedAmount <= 4 * 1024 * 1024
    )
      this.flushText(chatId)
    const every = Math.max(TEXT_EVERY_MS, (textStreams * 1000) / TEXT_PER_SECOND)
    live.timer = setTimeout(() => this.tickText(chatId, live), every)
  }

  private flushText(chatId: string): void {
    const live = this.texts.get(chatId)
    if (!live?.text) return
    const text = live.text
    live.text = ''
    if (!this.quiet.holdsDelta(chatId, text)) this.write({ t: 'delta', chatId, text })
  }

  private dropText(chatId: string): void {
    const live = this.texts.get(chatId)
    if (!live) return
    if (live.timer) clearTimeout(live.timer)
    this.texts.delete(chatId)
    textStreams--
  }

  /**
   * A live event of a chat still being caught up: the catch-up brings it from the log. A finished
   * message takes the place of the text held for it, which would otherwise show after it.
   */
  heldBack(event: WireEvent): void {
    if (['assistant', 'notice', 'turn_end'].includes(event.data.kind)) this.dropText(event.chatId)
  }

  private stopTexts(): void {
    for (const chatId of [...this.texts.keys()]) this.dropText(chatId)
  }

  private stopReplays(): void {
    for (const job of this.replays.values()) if (job.timer) clearTimeout(job.timer)
    this.replays.clear()
  }

  private stopReplay(chatId: string): void {
    const job = this.replays.get(chatId)
    if (job?.timer) clearTimeout(job.timer)
    this.replays.delete(chatId)
  }

  /** Send everything after `after`, as fast as the link takes it. */
  private startReplay(chatId: string, after: number): void {
    this.stopReplay(chatId)
    const now = Date.now()
    const asks = (this.replayAsks.get(chatId) ?? []).filter((t) => now - t < REPLAY_WINDOW_MS)
    asks.push(now)
    this.replayAsks.set(chatId, asks)
    const job: Replay = { after, page: [], timer: null }
    this.replays.set(chatId, job)
    const wait = replayDelay(asks.length)
    if (wait === 0) this.pumpReplay(chatId, job)
    else job.timer = setTimeout(() => this.pumpReplay(chatId, job), wait)
  }

  private pumpReplay(chatId: string, job: Replay): void {
    job.timer = null
    if (this.replays.get(chatId) !== job) return
    if (this.closed || !this.subs.has(chatId)) {
      this.replays.delete(chatId)
      return
    }
    // Done only when a page read in this very turn went out whole: while one waited, the chat may
    // have gone on, and its new events were held back for this.
    const held = job.page.length > 0
    let hasMore = false
    if (!held) ({ events: job.page, hasMore } = eventsAfter(chatId, job.after))
    while (job.page.length) {
      if (this.relay.bufferedAmount > REPLAY_HIGH_WATER || this.relay.queued > REPLAY_QUEUE) {
        job.timer = setTimeout(() => this.pumpReplay(chatId, job), 100)
        return
      }
      const event = job.page.shift()!
      job.after = event.seq
      this.send({ t: 'event', event })
    }
    if (held || hasMore) {
      job.timer = setTimeout(() => this.pumpReplay(chatId, job), 0)
      return
    }
    this.replays.delete(chatId)
    // Always, even when empty: a phone still holding words that were
    // since sent from the Mac has to hear that the composer is clear.
    this.send({ t: 'draft', chatId, text: draftOf(chatId) })
  }

  /** Called by the relay client when the phone went away. */
  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.withdrawOffer?.()
    this.stopReplays()
    this.stopTexts()
    remoteConnGone(this.id)
    this.onClosed(this)
  }

  async receive(data: string): Promise<void> {
    if (this.closed) return
    const first = !this.heard
    this.heard = true
    if (!this.keys) {
      if (!this.identify(data)) {
        // Nobody's key opens this — not our phone. Drop the connection.
        const pend = pendingPairing()
        const fp = pend ? createHash('sha256').update(pend.secret).digest('hex').slice(0, 8) : '-'
        console.log(
          `[companion] conn ${this.id}: first frame (${data.length} chars) opened by no key; pairing=${!!pend} secretFp=${fp} m=${machineId().slice(0, 8)} frame=${data.slice(0, 24)} devices=${allDeviceKeys().length}`
        )
        connLog(`conn ${this.id}: first frame opened by no key (pairing=${!!pend}); closed`)
        this.close()
        return
      }
      console.log(
        `[companion] conn ${this.id}: identified as ${this.pairing ? 'pairing' : this.deviceId}`
      )
    }
    const plain = this.opener!.open(data)
    if (plain === null) {
      console.log(
        `[companion] conn ${this.id}: frame from ${this.deviceId ?? 'pairing'} did not open (${data.length} chars) — closing`
      )
      connLog(`conn ${this.id}: frame from ${this.deviceId ?? 'pairing'} did not open; closed`)
      this.close()
      return
    }
    let frame: ClientFrame
    try {
      frame = JSON.parse(plain)
    } catch {
      return
    }
    // Same Wi-Fi: the frame that opened is what proves this is not a recording (the keys are this
    // connection's own), and it has to be the hello.
    if (this.direct && !this.helloDone) {
      if (frame.t !== 'hello') return void this.close()
      if (this.direct.next) commitRekey(this.direct.deviceId)
    }
    // A phone the relay kept from our previous link (it stays attached when a newer link of ours
    // replaces one it never saw close: wake, unlock, a network change) is announced to us as if
    // new. It pinned that link's salt, so it can read nothing this connection sends: it sat on
    // "Live" with every reply dropped until its ping gave up a minute later, while what it sent
    // meanwhile still ran here. A phone that really arrives says hello (a presence `req` can come
    // just before it on a fresh socket, so this is only for the kept ones). Close it: it
    // reconnects at once and says hello. Its frame is not acted on.
    if (first && this.resumed && !this.pairing && frame.t !== 'hello') {
      connLog(
        `conn ${this.id}: ${this.deviceId} kept from our previous link spoke with '${frame.t}': asked to reconnect`
      )
      this.close()
      return
    }
    // Anything at all from the phone, a ping included, is it still being there.
    if (this.authenticated) remoteHeard(this.id)
    await this.handle(frame)
  }

  private identify(data: string): boolean {
    const m = machineId()
    const aad = aadFor(m, 'p2m')
    const pending = pendingPairing()
    if (pending && probe(pending.keys.p2m, aad, data)) {
      this.bind(pending.keys)
      this.pairing = true
      return true
    }
    for (const { id, keys, next } of allDeviceKeys()) {
      if (probe(keys.p2m, aad, data)) {
        this.bind(keys)
        this.deviceId = id
        // The phone holds the secret we sent it: that is the secret now.
        if (next) commitRekey(id)
        return true
      }
    }
    return false
  }

  private bind(keys: DeviceKeys): void {
    const m = machineId()
    this.keys = keys
    this.sealer = new Sealer(keys.m2p, aadFor(m, 'm2p'))
    this.opener = new Opener(keys.p2m, aadFor(m, 'p2m'), this.direct !== null)
  }

  private async handle(frame: ClientFrame): Promise<void> {
    if (this.pairing) {
      if (frame.t !== 'pair') return
      const pending = pendingPairing()
      if (!pending) {
        this.send({ t: 'bye', reason: 'pairing-closed' })
        this.close(true)
        return
      }
      this.withdrawOffer = offerPairing(frame.device, (accepted) => {
        if (!accepted) {
          this.send({ t: 'bye', reason: 'pairing-closed' })
          this.close(true)
          return
        }
        const token = newToken()
        addDevice(frame.device, pending.secret, token)
        this.deviceId = frame.device.id
        this.pairing = false
        cancelPairing()
        this.send({ t: 'paired', token, machine: machineInfo() })
        this.onAuthed(this)
      })
      return
    }

    if (frame.t === 'hello') {
      this.chatsDelta = Array.isArray(frame.caps) && frame.caps.includes('chats-delta')
      this.takesAgentPage = Array.isArray(frame.caps) && frame.caps.includes('agent-page')
      this.takesPrompts = Array.isArray(frame.caps) && frame.caps.includes('prompts')
      this.takesBulkDelete = Array.isArray(frame.caps) && frame.caps.includes('bulk-delete')
      this.takesMacAsks = Array.isArray(frame.caps) && frame.caps.includes('mac-asks')
      this.takesDirect = Array.isArray(frame.caps) && frame.caps.includes('direct')
      this.sendOnly = Array.isArray(frame.caps) && frame.caps.includes('send-only')
      if (frame.v !== PROTOCOL_VERSION) {
        connLog(
          `conn ${this.id}: ${this.deviceId} hello with protocol ${frame.v} (${frame.app ?? '?'}): bye version`
        )
        this.send({ t: 'bye', reason: 'version' })
        this.close(true)
        return
      }
      if (
        !this.deviceId ||
        frame.device !== this.deviceId ||
        !tokenMatches(this.deviceId, frame.token)
      ) {
        connLog(
          `conn ${this.id}: hello from ${frame.device} (${frame.app ?? '?'}) refused: unauthorized`
        )
        this.send({ t: 'bye', reason: 'unauthorized' })
        this.close(true)
        return
      }
      connLog(`conn ${this.id}: ${this.deviceId} welcomed (${frame.app ?? '?'})`)
      this.helloDone = true
      this.relay.trust?.()
      touchDevice(this.deviceId)
      this.send({ t: 'welcome', machine: machineInfo(), tree: listTree(), chats: listChats() })
      // What each conversation already has open, so the phone can show the page
      // above its chat without waiting for the next navigation.
      for (const { paneId, state } of openPanes()) {
        const browser = wireBrowser(paneId, state)
        if (browser?.open) this.send({ t: 'browser', browser })
      }
      for (const paneId of openAgentPages()) {
        const browser = wireBrowser(paneId, null)
        if (browser) this.send({ t: 'browser', browser })
      }
      // And the simulators, so a phone opening a chat with a device on screen
      // shows it straight away rather than after the next boot.
      for (const { chatId, udid } of openSimulators()) {
        void deviceLabel(udid).then((device) =>
          this.send({ t: 'simulator', simulator: { chatId, open: true, udid, device } })
        )
      }
      // Remote control, when this Mac has it on: where it stands for this phone.
      if (remoteControlOn()) this.send({ t: 'remote', remote: remoteWire(this.id) })
      // The Mac's battery, for the phone to show beside its name.
      void readWireBattery().then((b) => {
        noteBattery(b)
        if (b) this.send({ t: 'battery', battery: b })
      })
      this.onAuthed(this)
      if (Array.isArray(frame.caps) && frame.caps.includes('rekey')) {
        const next = beginRekey(this.deviceId)
        if (next) this.send({ t: 'rekey', secret: next.toString('base64url') })
      }
      return
    }

    if (!this.authenticated) return

    switch (frame.t) {
      case 'subscribe': {
        this.subs.add(frame.chatId)
        let after = frame.afterSeq
        // The phone holds a log this chat no longer has (it was cleared):
        // have it drop that, and send the conversation from the start.
        if (logDiverged(frame.chatId, after, frame.afterTs)) {
          this.send({ t: 'reset', chatId: frame.chatId })
          after = 0
        }
        // A phone that is far behind (it cached the last few hundred events, and the chat has
        // since grown by thousands) was sent every one of them, page after page, and rebuilt
        // its screen from each: the long freezes after a reconnect. Past this many it starts
        // from the end instead, as a phone holding nothing does; the phone begins its copy there.
        const tailWanted = typeof frame.tail === 'number' && frame.tail > 0 ? frame.tail : 400
        if (after > 0 && lastChatEventSeq(frame.chatId) - after > CATCH_UP_MAX) {
          this.send({ t: 'reset', chatId: frame.chatId })
          after = 0
          after = tailStart(frame.chatId, tailWanted)
        }
        if (after === 0 && typeof frame.tail === 'number' && frame.tail > 0)
          after = tailStart(frame.chatId, frame.tail)
        // Replay everything the phone missed, in order, until we're caught up.
        this.startReplay(frame.chatId, after)
        return
      }
      case 'unsubscribe':
        this.subs.delete(frame.chatId)
        this.stopReplay(frame.chatId)
        this.dropText(frame.chatId)
        return
      case 'ping':
        this.send({ t: 'pong' })
        return
      case 'req': {
        if (frame.method === 'device.presence') {
          const p = frame.params as
            { active?: boolean; pushToken?: string; pushEnv?: 'production' | 'sandbox' } | undefined
          this.presenceActive = p?.active === true
          // Open on screen: it sees everything live, so the pushes waiting for it are seen.
          if (this.presenceActive) notePhoneSeen()
          if (this.deviceId && typeof p?.pushToken === 'string')
            setPushToken(this.deviceId, p.pushToken, p.pushEnv ?? 'production')
          this.send({ t: 'res', id: frame.id, ok: true })
          return
        }
        // The phone's own freeze reports, kept on the Mac under the phone's name
        // (see phone-diagnostics.ts).
        if (frame.method === 'diagnostics.report') {
          const r = savePhoneDiagnostic(
            join(app.getPath('userData'), 'phone-diagnostics'),
            this.deviceId ?? 'unknown',
            frame.params
          )
          if (r.ok) console.log(`[companion] phone diagnostic saved: ${r.file}`)
          this.send(
            r.ok
              ? { t: 'res', id: frame.id, ok: true }
              : {
                  t: 'res',
                  id: frame.id,
                  ok: false,
                  error: { code: 'bad-params', message: r.error }
                }
          )
          return
        }
        // Handled here, not in the RPC table: it needs to know which phone
        // wrote, so that phone is not sent its own words back.
        if (frame.method === 'chat.draft') {
          const p = frame.params as { chatId?: unknown; text?: unknown } | undefined
          if (typeof p?.chatId !== 'string' || typeof p.text !== 'string') {
            this.send({
              t: 'res',
              id: frame.id,
              ok: false,
              error: { code: 'bad-params', message: 'chatId and text' }
            })
            return
          }
          saveDraft(p.chatId, p.text, this)
          this.send({ t: 'res', id: frame.id, ok: true })
          return
        }
        // The remote-control methods need to know which phone wrote, and are
        // answered only with a paired device's connection behind them.
        if (frame.method.startsWith('remote.') && this.deviceId) {
          if (!this.helloDone) {
            this.send({
              t: 'res',
              id: frame.id,
              ok: false,
              error: { code: 'unavailable', message: 'Say hello first.' }
            })
            return
          }
          const r = await handleRemoteRpc(
            { connId: this.id, deviceId: this.deviceId },
            frame.method,
            frame.params
          )
          this.send(
            r.ok
              ? { t: 'res', id: frame.id, ok: true, result: r.result }
              : { t: 'res', id: frame.id, ok: false, error: r.error }
          )
          return
        }
        if (isMacAskMethod(frame.method)) {
          const r =
            this.deviceId && this.helloDone && !this.sendOnly
              ? await handleMacAskRpc(this.deviceId, frame.method, frame.params)
              : {
                  ok: false as const,
                  error: { code: 'unavailable' as const, message: 'Open Superagent to answer this.' }
                }
          this.send(
            r.ok
              ? { t: 'res', id: frame.id, ok: true, result: r.result }
              : { t: 'res', id: frame.id, ok: false, error: r.error }
          )
          return
        }
        // Running a Conductor, Auto-allow above all, and the person's own agents (apps.*) are for the app itself: never the share sheet's link.
        if (forFullPhone(frame.method) && !(this.deviceId && this.helloDone && !this.sendOnly)) {
          this.send({
            t: 'res',
            id: frame.id,
            ok: false,
            error: { code: 'unavailable', message: 'Open Superagent to do this.' }
          })
          return
        }
        // Keys and logins: which phone answers is this connection's, never what the frame says. The
        // share sheet's link has no business there.
        if (isSecureMethod(frame.method)) {
          const r =
            this.deviceId && this.helloDone && !this.sendOnly
              ? handleSecureRpc(this.deviceId, frame.method, frame.params)
              : {
                  ok: false as const,
                  error: { code: 'unavailable' as const, message: 'Open Superagent to answer this.' }
                }
          this.send(
            r.ok
              ? { t: 'res', id: frame.id, ok: true, result: r.result }
              : { t: 'res', id: frame.id, ok: false, error: r.error }
          )
          return
        }
        // Whole chats, to read and to change (history-rpc.ts): for the app itself, never the share sheet's link.
        if (isHistoryMethod(frame.method) && !this.fullPhone) {
          this.send({
            t: 'res',
            id: frame.id,
            ok: false,
            error: { code: 'unavailable', message: 'Open Superagent to do this.' }
          })
          return
        }
        const res = await handleRpc(frame.method, frame.params, this.deviceId ?? undefined)
        this.send(
          res.ok
            ? { t: 'res', id: frame.id, ok: true, result: res.result }
            : { t: 'res', id: frame.id, ok: false, error: res.error }
        )
        return
      }
      default:
        return
    }
  }
}

export function machineInfo(): WireMachine {
  const packages = packageLevels()
  return {
    name: prettyHostname(),
    appVersion: app.getVersion(),
    protocol: PROTOCOL_VERSION,
    // Said only while Remote control is switched on here: a phone shows
    // "Control this Mac" from this and from nothing else.
    ...(remoteControlOn() ? { remoteControl: true } : {}),
    // The Conductor methods this build answers (see WireMachine.conductor).
    conductor: 18,
    // The prompt library's methods (see WireMachine.promptLibrary).
    promptLibrary: 1,
    // `activity.*`: the phone's Live Activity, kept current while its app is closed.
    workActivity: 1,
    // Keys and saved logins can be answered from a phone (see WireMachine.approvals).
    approvals: 2,
    // The phone's work packages (see WireMachine.packages).
    ...(packages ? { packages } : {})
  }
}
