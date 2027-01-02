import { addPhoneWorkspace, workspaceAdd } from './workspace-add'
import { workActivityRpc } from './work-activity-live'
import { WATCH_MESSAGE_PREFIX, watchMessageAllowed } from '../watch-message'
import { bareAddress, bareText } from '../../shared/bare-address'
import { frameWanted, mirrorShotWidth } from '../../shared/mirror-shot'
import { noteConductorSend } from '../browser-ask'
import { conductorMarks, conductorOfMain } from '../conductor-store'
import {
  COMPACT_QUEUED_NOTICE,
  compactText,
  parseConductorSlash
} from '../../shared/conductor-slash'
import { addPersonWaitApprovalProbe, nudgeBlocked, pickOfOpenAsk } from '../person-wait'
import { agentLog } from '../agent-log'
import { listCalendarEvents, openCards, tailChatEvents, tailChatTexts } from '../store'
import { markTitledByPerson } from '../../shared/agent-title'
import { personWroteAfter } from '../../shared/push-digest'
import { isNudge, isSystemNotice } from '../../shared/system-notice'
import { nextPlace, placeNow } from '../stop-place'
import { handCard, todayAsk as todayAsk_ } from '../today'
import { allowsMore } from '../auto-allow'
import { isMoreLine, MORE_LINE_WORDS, todayCards } from './today-cards'
import { boardForPhone, bodyFromPhone, CUT_WORDS, sentWhole, tooLongWords } from './board-cards'
import { CARD_BODY_MAX } from '../../shared/card-limits'
import { duplicateChat } from '../chat-duplicate'
import { receivedChatScope } from '../user-app-guard'
import { onlyClaude } from '../ship-guard'
import { isAppleModel } from '../../shared/apple-chat'
import { discoverSkills } from '../skills'
import { libraryRpc } from './library-rpc'
import { addSavedPrompt, listSaved, removeSavedPrompt } from '../saved-prompts'
import { z } from 'zod'
import {
  getFullTree,
  listAllChats,
  getDb,
  getChat,
  getChatProvider,
  getWorkspace,
  kvGet,
  listCards,
  createChat,
  spaceOfChat,
  deleteChat,
  setChatTitle,
  kvSet,
  lastChatPreview,
  searchChats,
  addCard,
  getCard,
  updateCard,
  moveCard,
  getWorkspacePath,
  chatCwd,
  setChatProvider,
  setChatPinned,
  reorderPinned,
  archiveChats,
  clearChatSession,
  isIncognitoChat,
  setChatSession,
  swapAgentSession,
  isPendingBranch,
  markPendingBranch,
  takePendingBranch,
  createGroup,
  updateGroup,
  moveChatToWorkspace,
  deleteGroup,
  createBrowserWorkspace,
  deleteWorkspace,
  tabsGroupId,
  ensureDesktopWorkspace,
  DESKTOP_WORKSPACE_ID,
  TABS_GROUP,
  getChatModel,
  addQueuedSend,
  cancelQueuedSend,
  listQueuedSends,
  agentSaidInChat
} from '../store'
import { modeBelongsTo, modelBelongsTo, startModel, toProvider } from '../../shared/agent-provider'
import { accountForChat, listAccounts, pickChatAccount, refreshUsage } from '../accounts'
import { createHash } from 'crypto'
import { homedir, tmpdir } from 'os'
import {
  readdirSync,
  existsSync,
  openSync,
  readSync,
  closeSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeSync
} from 'fs'
import { execFile } from 'child_process'
import { promisify } from 'util'
import * as auto from '../automation'
import {
  browserFor,
  externalBrowserForPane,
  installedBrowsers,
  switchBrowser
} from '../external-browser'
import {
  getPaneWebContents,
  ensureBackgroundPane,
  ensureCompositing,
  releaseCompositing,
  holdCompositing,
  paneViewSize,
  skipNativeMenuFor
} from '../browser'
import { standingTab } from '../chat-browser-tabs'
import { playingInput } from '../keyboard-owner'
import { browserInputParams, deliverBrowserInput } from './browser-input'
import { openSimulators, simStill, deviceLabel, sendSimInput } from '../simulator'
import { listWorktrees } from '../files'
import { PICTURE_MAX_BYTES } from '../picture-size'
import { FOLDER_STAYED } from '../../shared/folder-stays'
import { copyKind, copyStaysNow, copyUse, cutChatBranch, removeAndSay } from '../chat-copy'
import { deleteSettled, isBeingDeleted, stopAndWait } from '../chat-stop'
import { deleteChatFromPhone } from './chat-delete'
import { clearLazyCopy, lazyState, snapshotSharedFolder } from '../lazy-copy'
import { refreshKeptCopy } from '../warm-copy'
import { nativeImage, BrowserWindow } from 'electron'
import { statSync } from 'fs'
import { extname, resolve, sep, join } from 'path'
import * as phoneQueue from '../phone-queue'
import {
  agentPidsOf,
  markContextLost,
  startAgent,
  stopAgent,
  sendToAgent,
  hardInterruptAgent,
  takeBackSends,
  agentBus,
  findSessionByChat,
  isFolding,
  listSessions,
  getSessionOpts,
  setResendWithoutWindow,
  AgentStartOptions
} from '../agent'
import {
  gitBranch,
  gitBranches,
  gitCheckout,
  gitSubrepos,
  listProjectFiles,
  readTextFile,
  phoneFilePath,
  resolveInside
} from '../files'
import { keptShownImage } from '../shown-images'
import { pdfInfo } from '../pdf-info'
import { listRoutines, runRoutine, setRoutineEnabled } from '../routines'
import { gateIsLogin, gateIsMacOnly, hasPendingGate, resolveGate } from '../hooks'
import { LOGIN_PHONE_LINE } from '../../shared/logins'
import { KEY_PHONE_LINE } from '../../shared/keys'
// A permission prompt the person has not answered: no automatic nudge goes to that agent.
addPersonWaitApprovalProbe((chatId) => hasPendingGate(chatId))
import { workspaceStatuses } from './status'
import { isGenerating, logBus, record } from './log'
import { isChatActive } from './reaper'
import { loopCommand, loopFor, setUnattendedSend } from '../loops'
import { pushChats } from './index'
import { SPACES_METHODS, handleSpacesRpc } from './spaces-rpc'
import { agentsRpc } from './agents-rpc'
import { appsRpc } from './apps-rpc'
import { buildsRpc } from './builds-rpc'
import { historyRpc } from './history-rpc'
import { listsRpc } from './lists-rpc'
import { panelsRpc } from './panels-rpc'
import { macSettingsRpc } from './mac-settings-rpc'
import { broadcastToWindows } from '../util'
import type {
  RpcMethod,
  RpcErrorCode,
  WireGroup,
  WireChat,
  ChatSendParams,
  ApprovalAnswerParams,
  WireBrowserShot,
  WireAccounts,
  WireBrowserChoices,
  WireFileContent,
  WireFileChunk,
  WireDir
} from '../../shared/companion-protocol'
import { FILE_CHUNK_BYTES, FILE_CHUNK_MAX_BYTES } from '../../shared/companion-protocol'
import { readThumbnail } from './attachments'
import { detectProjectIcon, iconKvKey } from '../project-icon'
import { listBackgroundTasks, stopBackgroundTask } from '../files'
import { inWorktree, worktreeProject } from '../../shared/worktree-path'

/**
 * What the phone may ask the Mac to do. Every method is a thin adapter onto a
 * function main already has; params are validated before anything runs.
 */

export type RpcResult =
  { ok: true; result?: unknown } | { ok: false; error: { code: RpcErrorCode; message: string } }

/** The phone's work packages, each with its methods in its own file. */
const PACKAGES: ((
  method: string,
  params: unknown,
  phone: string
) => Promise<RpcResult | null>)[] = [
  agentsRpc,
  historyRpc,
  listsRpc,
  panelsRpc,
  macSettingsRpc,
  buildsRpc,
  workActivityRpc,
  appsRpc
]

const fail = (code: RpcErrorCode, message: string): RpcResult => ({
  ok: false,
  error: { code, message }
})

const permissionModes = z.enum(['bypassPermissions', 'acceptEdits', 'plan', 'ask'])
const chatSend = z.object({
  chatId: z.string().min(1),
  text: z.string().max(200_000),
  images: z
    .array(z.object({ mediaType: z.string().regex(/^image\//), data: z.string().max(5_000_000) }))
    .max(10)
    .optional(),
  localId: z.string().max(80).optional(),
  model: z.string().max(60).optional(),
  permissionMode: permissionModes.optional(),
  /**
   * WhatsApp-style quote: the message this one answers. Any length is taken and
   * kept to its first 4,000 characters (the agent is told only the first 400 of
   * it, see replyPrefix). Refusing a longer one refused the whole message: on
   * the phone, a reply to any long answer of the agent's could not be sent,
   * while the same reply from this Mac's window went through.
   */
  replyTo: z
    .object({
      role: z.enum(['user', 'assistant']),
      text: z
        .string()
        .max(200_000)
        .transform((t) => t.slice(0, 4_000))
    })
    .optional()
})
const chatSetAgent = z.object({
  chatId: z.string().min(1),
  provider: z.enum(['claude', 'codex', 'antigravity'])
})
const accountsList = z.object({ chatId: z.string().min(1).optional() })
const accountsPick = z.object({ chatId: z.string().min(1), accountId: z.string().min(1) })
const browserSet = z.object({
  chatId: z.string().min(1),
  id: z.enum(['builtin', 'brave', 'chrome', 'edge'])
})
const chatRename = z.object({ chatId: z.string().min(1), title: z.string().min(1).max(120) })
const chatPin = z.object({ chatId: z.string().min(1), pinned: z.boolean() })
const chatArchive = z.object({
  chatIds: z.array(z.string().min(1)).min(1).max(500),
  archived: z.boolean()
})
const chatReorderPinned = z.object({ chatIds: z.array(z.string().min(1)).max(500) })
const chatId = z.object({ chatId: z.string().min(1) })
const chatDelete = z.object({
  chatId: z.string().min(1),
  changes: z.enum(['ask', 'keep', 'throw']).optional()
})
const chatLoop = z.object({ chatId: z.string().min(1), text: z.string().min(1).max(20_000) })
const chatQueueSend = z.object({ chatId: z.string().min(1), text: z.string().min(1).max(200_000) })
const chatCancelQueuedSend = z.object({ chatId: z.string().min(1), id: z.string().min(1) })
const backgroundStop = z.object({ chatId: z.string().min(1), toolUseId: z.string().min(1) })
// root: the conversation that lives in the project folder, which never cuts a
// branch. Anything else is a new conversation and gets its own copy on its
// first message. Older phones send neither, and a phone's "+ New chat" is the
// common case, so absent means new.
// `spaceId`: the workspace the phone shows, which is its own choice, not the Mac's. Absent from an older phone.
const chatCreate = z.object({
  workspaceId: z.string().min(1),
  root: z.boolean().optional(),
  spaceId: z.string().optional(),
  // The same ask again (its answer was lost on the way): the chat already made for it, not another one.
  requestId: z.string().min(1).max(200).optional()
})
/** Chats made for a phone's `requestId`, in that project and workspace: the same share aimed elsewhere is another
 *  chat. Memory only: the phone keeps the chat's id once it has heard it. */
const createdFor = new Map<string, string>()
const skillsList = z.object({
  provider: z.enum(['claude', 'codex', 'antigravity']).optional(),
  workspaceId: z.string().min(1).optional()
})
// `decisions`: the feed version the phone reads (WireMachine.conductor 18); an older phone sends none.
const conductorGet = z.object({ workspaceId: z.string().min(1), decisions: z.number().optional() })
const projectLook = z.object({
  id: z.string().min(1),
  // A PNG data URI (the phone draws emoji/letters badges itself), or null = back to the folder's own.
  icon: z.string().max(400_000).nullable().optional(),
  undo: z.boolean().optional()
})
const conductorAgent = z.object({
  workspaceId: z.string().min(1),
  chatId: z.string().min(1),
  action: z.enum(['mark', 'keepGoing', 'keepUntilDone', 'startNow', 'runNow']),
  // mark: 'idle' (Not finished) | 'later' | 'done' (Finished), with an optional one-line note
  state: z.enum(['idle', 'later', 'done']).optional(),
  note: z.string().max(300).optional(),
  on: z.boolean().optional()
})
const conductorAutoAllow = z.object({
  workspaceId: z.string().min(1),
  on: z.boolean(),
  keep: z.boolean().optional()
})
const conductorSelfAnswer = z.object({
  workspaceId: z.string().min(1),
  on: z.boolean().optional()
})
const conductorRouting = z.object({
  workspaceId: z.string().min(1),
  routing: z.enum(['auto', 'confirm'])
})
const conductorEnable = z.object({
  workspaceId: z.string().min(1),
  adopt: z.array(z.string()).max(200).optional()
})
const conductorMessages = z.object({ chatId: z.string().min(1) })
const conductorBulkDelete = z.union([
  z.object({ triage: z.string().min(1).max(100) }).strict(),
  z
    .object({
      answer: z.string().min(1).max(100),
      // null = Cancel. Main cuts the ids to what the question listed.
      ids: z.array(z.string().max(100)).max(5000).nullable()
    })
    .strict(),
  z.object({ undo: z.string().min(1).max(100) }).strict()
])
const conductorSeen = z.object({ chatId: z.string().min(1) })
const conductorGroup = z.object({
  workspaceId: z.string().min(1),
  action: z.record(z.string(), z.unknown())
})
const conductorSend = z
  .object({
    chatId: z.string().min(1),
    text: z.string().max(20_000),
    // Pictures from the card's composer on the phone, the same as a pasted picture on the Mac's card.
    images: z
      .array(z.object({ mediaType: z.string().regex(/^image\//), data: z.string().max(5_000_000) }))
      .max(6)
      .optional()
  })
  .refine((v) => v.text.trim().length > 0 || (v.images?.length ?? 0) > 0, 'text or images')
const conductorSession = z.object({
  workspaceId: z.string().min(1),
  chatId: z.string().min(1),
  action: z.enum(['close', 'reopen', 'connect', 'disconnect'])
})
const conductorMemory = z.object({
  workspaceId: z.string().min(1),
  forget: z.string().min(1).max(200).optional()
})
// The person's Conductor rules (level 7): list, or one change and then the list.
const conductorRules = z.object({
  workspaceId: z.string().min(1),
  action: z.enum(['add', 'update', 'remove', 'restore']).optional(),
  scope: z.enum(['global', 'project']).optional(),
  id: z.string().min(1).max(20).optional(),
  text: z.string().min(1).max(300).optional(),
  enabled: z.boolean().optional()
})
const conductorImage = z.object({
  workspaceId: z.string().min(1),
  chatId: z.string().min(1),
  path: z.string().min(1).max(4000)
})
const conductorMerge = z.object({ workspaceId: z.string().min(1), chatId: z.string().min(1) })
const todayGet = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
const todayHand = z.object({ cardId: z.string().min(1) })
const todayAsk = z.object({ text: z.string().min(1).max(200_000) })
const savedAdd = z.object({ chatId: z.string().min(1), text: z.string().min(1).max(200_000) })
const savedRemove = z.object({ chatId: z.string().min(1), id: z.string().min(1) })
const approvalAnswer = z.object({
  id: z.string().min(1),
  approve: z.boolean(),
  trustRest: z.boolean().optional(),
  /** The phone ran Face ID (or the passcode) for this answer. */
  faceId: z.boolean().optional()
})
const routineRun = z.object({ id: z.string().min(1) })
const routineEnable = z.object({ id: z.string().min(1), enabled: z.boolean() })
const boardList = z.object({ workspaceId: z.string().min(1) })
const cardStatus = z.enum(['todo', 'doing', 'testing', 'done'])
const boardAdd = z.object({
  workspaceId: z.string().min(1),
  title: z.string().min(1).max(200),
  body: z.string().max(20_000).optional(),
  status: cardStatus.optional()
})
const boardUpdate = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200).optional(),
  body: z.string().max(20_000).optional(),
  status: cardStatus.optional(),
  tags: z.array(z.string().max(40)).max(20).optional()
})
const boardMove = z.object({
  id: z.string().min(1),
  status: cardStatus,
  beforeId: z.string().nullable().optional()
})
const browserOpen = z.object({ chatId: z.string().min(1), url: z.string().min(1).max(4000) })
const browserShot = z.object({
  chatId: z.string().min(1),
  maxWidth: z.number().int().min(200).max(1600).optional(),
  /** The digest of the frame the phone holds, so a still page costs no bytes. */
  have: z.string().optional()
})
const simShot = z.object({ chatId: z.string().min(1), have: z.string().optional() })
const simInput = z.object({
  chatId: z.string().min(1),
  // Passed through to the Mac's own injector; it validates the shape.
  action: z.record(z.string(), z.unknown())
})
const browserNav = z.object({
  chatId: z.string().min(1),
  action: z.enum(['back', 'forward', 'reload'])
})
const workspaceId = z.object({ workspaceId: z.string().min(1) })
const fileRead = z.object({
  workspaceId: z.string().min(1),
  path: z.string().min(1).max(4000),
  /** The conversation asking. On a worktree chat its files live there, not in the project. */
  chatId: z.string().min(1).optional()
})
const chatImage = z.object({
  messageId: z.string().min(1).max(200),
  index: z.number().int().min(0).max(32)
})
const projectIcon = z.object({
  workspaceId: z.string().min(1),
  path: z.string().min(1).max(4000)
})
// 480 kB a slice: 2000 of them is a ~900 MB video, the ceiling the phone states.
const UPLOAD_MAX_CHUNKS = 2000
const chatUpload = z.object({
  uploadId: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  index: z
    .number()
    .int()
    .min(0)
    .max(UPLOAD_MAX_CHUNKS - 1),
  chunks: z.number().int().min(1).max(UPLOAD_MAX_CHUNKS),
  data: z.string().max(700_000)
})
const fileChunk = z.object({
  workspaceId: z.string().min(1),
  path: z.string().min(1).max(4000),
  index: z.number().int().min(0).max(10_000),
  chatId: z.string().min(1).optional()
})
const fileList = z.object({
  workspaceId: z.string().min(1),
  chatId: z.string().min(1).optional()
})

/**
 * Where to look for a conversation's files: its worktree when the chat has one,
 * the project otherwise. A chat on a worktree writes there and nowhere else, so
 * rooting on the project shows main and hides everything the agent just made.
 */
function rootFor(p: { workspaceId: string; chatId?: string }): string | undefined {
  return (p.chatId ? chatCwd(p.chatId) : undefined) ?? getWorkspacePath(p.workspaceId)
}
const gitCheckoutParams = z.object({
  workspaceId: z.string().min(1),
  branch: z.string().min(1).max(200)
})
const chatSearch = z.object({
  query: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(100).optional()
})

const browserCreate = z.object({ url: z.string().max(4000).optional() })
const idParam = z.object({ id: z.string().min(1) })
const workspaceRename = z.object({ id: z.string().min(1), name: z.string().min(1).max(80) })
const chatMove = z.object({ chatId: z.string().min(1), workspaceId: z.string().min(1) })
const groupCreate = z.object({ name: z.string().max(80).optional() })
const groupRename = z.object({ id: z.string().min(1), name: z.string().min(1).max(80) })
const dirsParams = z.object({ path: z.string().max(4000).optional() })

/** How much of a text file a phone gets; the rest is marked truncated. */
const PHONE_TEXT_BYTES = 400_000
/** And of its answer, under the relay's limit once sealed. */
const PHONE_TEXT_WIRE_BYTES = 650_000
/** The largest picture a phone gets back: base64 twice over, 540,000 bytes are 960,000 on the wire. */
const PHONE_IMAGE_BYTES = 540_000
/**
 * The mirror is a live STREAM, not a one-off picture: a frame a second to a
 * moving screen, shown on the phone in a thumb-wide column. A 600 KB frame
 * there is thrown away on arrival and only bills the relay — a moving mirror
 * was ~40 MB a minute. Cap mirror frames far smaller; the still-image viewer
 * (readForPhone) keeps the bigger cap because it is a single crisp view.
 */
const MIRROR_IMAGE_BYTES = 140_000
/** How long a pane keeps painting after the phone last touched it. */
const PHONE_INPUT_HOLD_MS = 4000

export async function handleRpc(
  method: RpcMethod,
  params: unknown,
  /** Which paired phone asks. */
  phone = ''
): Promise<RpcResult> {
  try {
    // A phone that knows an incognito chat's id (it cannot, but ids are only
    // names) is told there is no such chat, for every method that names one.
    const named = (params as { chatId?: unknown } | null)?.chatId
    if (typeof named === 'string' && isIncognitoChat(named))
      return fail('not-found', 'no such chat')
    // Workspaces and Favorites live in their own file.
    if ((SPACES_METHODS as readonly string[]).includes(method)) {
      const done = await handleSpacesRpc(method, params)
      if (done) return done as RpcResult
    }
    for (const answer of PACKAGES) {
      const done = await answer(method, params, phone)
      if (done) return done
    }
    switch (method) {
      case 'tree.list':
        return { ok: true, result: listTree() }
      case 'chat.list':
        return { ok: true, result: listChats() }
      case 'splits.list':
        return { ok: true, result: { splits: listSplits() } }
      case 'watch.status': {
        const p = z.object({ chatId: z.string().min(1), projectId: z.string().min(1) }).safeParse(params)
        if (!p.success) return fail('bad-params', 'Open on iPhone')
        return { ok: true, result: { version: 1, allowed: watchMessageAllowed(p.data.chatId, p.data.projectId) } }
      }
      case 'watch.message': {
        const p = z.object({ chatId: z.string().min(1), projectId: z.string().min(1),
          text: z.string().min(1).max(4000), localId: z.string().min(1).max(80) }).safeParse(params)
        if (!p.success || !watchMessageAllowed(p.data.chatId, p.data.projectId)) return fail('unavailable', 'Open on iPhone')
        return sendToChat({ chatId: p.data.chatId, text: WATCH_MESSAGE_PREFIX + p.data.text,
          localId: p.data.localId, source: 'superagent' })
      }
      case 'chat.send': {
        const p = chatSend.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        return sendToChat(p.data)
      }
      // A `/loop …` typed on the phone: start, stop or explain, the same as the
      // window's composer. The answer lands in the conversation as a notice.
      case 'chat.loop': {
        const p = chatLoop.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
        const said = loopCommand(p.data.chatId, p.data.text)
        if (said === null) return fail('bad-params', 'not a /loop command')
        record(p.data.chatId, { kind: 'notice', text: said })
        return { ok: true, result: { message: said } }
      }
      case 'chat.interrupt': {
        const p = chatId.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const s = findSessionByChat(p.data.chatId)
        if (!s) {
          phoneQueue.keep(p.data.chatId)
          // Between two runs: what waited for the next one is taken back, "Until done" included.
          const on = stoppedIdle(p.data.chatId)
          if (takeBackSends(p.data.chatId) || on) return { ok: true }
          return fail('not-found', 'no running agent for this chat')
        }
        // Taking over is not "keep going": a message queued for after this
        // turn stays queued for the NEXT one, the same as the desktop's own
        // hold-to-send does, rather than firing straight into the interrupt.
        interruptedChats.add(p.data.chatId)
        stoppedAt.set(p.data.chatId, Date.now())
        await hardInterruptAgent(s.id, { why: 'phone' })
        return { ok: true }
      }
      // Hold a message to send once the chat's current turn ends. Stored on
      // this Mac (not the phone) so it goes out whether or not the phone is
      // still around to see the turn finish — see the queued_sends flush below.
      case 'chat.queueSend': {
        const p = chatQueueSend.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
        // Nothing running to wait for: send it now instead of queuing it
        // forever, the same rule the composer itself applies before holding.
        // Between two agents the older ones are still here: it goes behind them.
        const between = !isGenerating(p.data.chatId) && phoneQueue.onItsWay(p.data.chatId)
        if (!between && !isGenerating(p.data.chatId)) {
          const sent = await sendToChat({ chatId: p.data.chatId, text: p.data.text })
          return sent.ok ? { ok: true, result: { id: null, sent: true } } : sent
        }
        const id = addQueuedSend(p.data.chatId, p.data.text)
        queuedAt.set(id, nextPlace())
        if (between) phoneQueue.idle(p.data.chatId)
        return { ok: true, result: { id } }
      }
      case 'chat.cancelQueuedSend': {
        const p = chatCancelQueuedSend.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        queuedAt.delete(p.data.id)
        cancelQueuedSend(p.data.chatId, p.data.id)
        return { ok: true }
      }
      case 'chat.create': {
        const p = chatCreate.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getWorkspace(p.data.workspaceId)) return fail('not-found', 'no such project')
        const asked =
          p.data.requestId && JSON.stringify([p.data.requestId, p.data.workspaceId, p.data.spaceId])
        const made = asked ? createdFor.get(asked) : undefined
        if (made && getChat(made)) return { ok: true, result: { chatId: made, spaceId: spaceOfChat(made) } }
        const id = createChat(p.data.workspaceId, undefined, false, p.data.spaceId)
        if (asked) {
          createdFor.set(asked, id)
          if (createdFor.size > 500) createdFor.delete(createdFor.keys().next().value as string)
        }
        if (!p.data.root) markPendingBranch(id)
        // Every phone (and the desktop sidebar) learns about the new row now.
        broadcastToWindows('projects:changed', {})
        pushChats()
        // `spaceId` says where it went; its absence tells the phone of a Mac that ignores the ask.
        return { ok: true, result: { chatId: id, spaceId: spaceOfChat(id) } }
      }
      // Duplicate a conversation (transcript, agent, model; pinned when it is).
      case 'chat.duplicate': {
        const p = chatId.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const copy = await duplicateChat(p.data.chatId)
        if (!copy) return fail('not-found', 'no such chat')
        broadcastToWindows('projects:changed', {})
        pushChats()
        return { ok: true, result: copy }
      }
      // Move a conversation to the other agent, from the phone.
      //
      // The same thing the Mac's own picker does: the session of the agent being
      // left is kept for when the chat comes back to it.
      case 'chat.setAgent': {
        const p = chatSetAgent.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
        // Somebody else's app stays with Claude: nothing is stopped for a switch that cannot be.
        if (receivedChatScope(p.data.chatId)) {
          if (p.data.provider !== 'claude')
            return fail('unavailable', 'Somebody else made this agent, so it always runs on Claude.')
          setChatProvider(p.data.chatId, 'claude')
          return { ok: true }
        }
        if (onlyClaude(p.data.chatId) && p.data.provider !== 'claude') return fail('unavailable', 'Ship check works with Claude only for now.')
        const running = findSessionByChat(p.data.chatId)
        if (running) stopAgent(running.id, 'phone: switched agent')
        // An agent that ran this chat before resumes its own thread and is told
        // only what it missed (swapAgentSession); a newcomer gets the recap.
        const to = toProvider(p.data.provider)
        const back = swapAgentSession(p.data.chatId, to)
        setChatProvider(p.data.chatId, to)
        if (back) setChatSession(p.data.chatId, back, to)
        else {
          clearChatSession(p.data.chatId)
          markContextLost(p.data.chatId)
        }
        broadcastToWindows('projects:changed', {})
        pushChats()
        return { ok: true }
      }
      case 'chat.rename': {
        const p = chatRename.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
        setChatTitle(p.data.chatId, p.data.title.trim())
        // The person renamed it from the phone: Superagent never renames it for them.
        markTitledByPerson(kvSet, p.data.chatId)
        broadcastToWindows('projects:changed', {})
        pushChats()
        return { ok: true }
      }
      case 'chat.delete': {
        const p = chatDelete.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
        const r = await deleteChatFromPhone(p.data.chatId, p.data.changes, {
          chat: getChat,
          // Quiet: a window that shows the chat lets it sleep instead of starting its agent again.
          stop: (id, why) =>
            stopAndWait(id, agentPidsOf(id), () => {
              const s = findSessionByChat(id)
              if (s) stopAgent(s.id, why, { quiet: true })
            }),
          shared: (id, cwd) => copyUse(cwd, [id]).state !== 'free',
          remove: deleteChatFully
        })
        if ('refused' in r) return fail('unavailable', r.refused)
        return { ok: true, result: r }
      }
      case 'chat.pin': {
        const p = chatPin.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
        setChatPinned(p.data.chatId, p.data.pinned)
        broadcastToWindows('projects:changed', {})
        pushChats()
        return { ok: true }
      }
      // Archive or bring back (the Mac's archiveChats: kept whole, out of the lists, every window told).
      case 'chat.archive': {
        const p = chatArchive.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        return { ok: true, result: { changed: archiveChats(p.data.chatIds, p.data.archived) } }
      }
      case 'chat.reorderPinned': {
        const p = chatReorderPinned.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        reorderPinned(p.data.chatIds)
        broadcastToWindows('projects:changed', {})
        pushChats()
        return { ok: true }
      }
      case 'approval.answer': {
        const p = approvalAnswer.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const a: ApprovalAnswerParams = p.data
        if (a.id.startsWith('key-')) return fail('unavailable', `${KEY_PHONE_LINE}.`)
        if (gateIsLogin(a.id)) return fail('unavailable', `${LOGIN_PHONE_LINE}.`)
        if (a.approve && gateIsMacOnly(a.id) && !a.faceId)
          return fail(
            'unavailable',
            'Letting an agent use your Mac needs Face ID on the phone, or a click at the Mac.'
          )
        const done = resolveGate(a.id, a.approve, a.trustRest ?? false, 'ios', !!a.faceId)
        return done ? { ok: true } : fail('gone', 'that approval is no longer waiting')
      }
      // Today on the phone: the day's events and every project's open to-dos.
      // The Conductor's sessions for a project: what the Sessions tab shows on the Mac.
      case 'conductor.get': {
        const p = conductorGet.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorStateFor, phoneDecisionsFor } = await import('../conductor-tools')
        const state = conductorStateFor(p.data.workspaceId)
        const decisions = state && p.data.decisions ? phoneDecisionsFor(p.data.workspaceId, state) : null
        return state
          ? { ok: true, result: decisions ? { ...state, decisions } : state }
          : fail('not-found', 'no Conductor in this project')
      }
      case 'conductor.routing': {
        const p = conductorRouting.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { setConductorRouting } = await import('../conductor-tools')
        return setConductorRouting(p.data.workspaceId, p.data.routing)
          ? { ok: true, result: {} }
          : fail('not-found', 'no Conductor in this project')
      }
      case 'conductor.agent': {
        // The agent card's actions the Mac has on its ⋯ menu and hover bar (Conductor level 13).
        const p = conductorAgent.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const ct = await import('../conductor-tools')
        const { conductorOfWorker } = await import('../conductor-store')
        const d = p.data
        if (d.action !== 'startNow' && !conductorOfWorker(getDb(), d.chatId)) return fail('not-found', 'not an agent')
        let ok = false
        if (d.action === 'mark') {
          ct.setHandState(d.chatId, d.state ?? 'idle', 'person', d.note?.trim() || undefined)
          ok = true
        } else if (d.action === 'keepGoing') {
          const { setKeepOff } = await import('../conductor-store')
          ok = setKeepOff(getDb(), d.chatId, d.on === false)
        } else if (d.action === 'keepUntilDone') {
          ok = ct.setKeepGoingUntilDone(d.chatId, d.on === true)
        } else if (d.action === 'startNow') {
          ok = !!(await ct.spawnQueue.release(d.chatId))
        } else {
          const { gate } = await import('../governor')
          ok = gate.skip(d.chatId)
        }
        ct.conductorChanged(d.workspaceId)
        return ok ? { ok: true, result: {} } : fail('unavailable', 'that did not apply to this agent now')
      }
      case 'conductor.autoAllow': {
        const p = conductorAutoAllow.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { autoAllowState, conductorStateFor, setAutoAllow } = await import('../conductor-tools')
        if (!conductorStateFor(p.data.workspaceId)) return fail('not-found', 'no Conductor in this project')
        // Unsigned, from an app before `agents.autoAllowRule`: it may allow less, never more. Nothing is
        // waited for between this look and the change.
        if (allowsMore(autoAllowState(p.data.workspaceId), p.data.on, p.data.keep))
          return fail('unavailable', 'Update Superagent on this device, or turn it on at your Mac')
        return { ok: true, result: await setAutoAllow(p.data.workspaceId, p.data.on, p.data.keep) }
      }
      case 'conductor.selfAnswer': {
        // This Conductor's Answers: Off / Obvious; `on` left out only reads it (Settings on the phone).
        const p = conductorSelfAnswer.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { setConductorSelfAnswer } = await import('../conductor-tools')
        const on = setConductorSelfAnswer(p.data.workspaceId, p.data.on)
        return on === null ? fail('not-found', 'no Conductor in this project') : { ok: true, result: { on } }
      }
      case 'conductor.enable': {
        const p = conductorEnable.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorEnableFor } = await import('../conductor-tools')
        const state = conductorEnableFor(p.data.workspaceId, p.data.adopt ?? [])
        return state ? { ok: true, result: state } : fail('not-found', 'no such project')
      }
      case 'conductor.removePreview': {
        const p = conductorGet.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorRemovePreview } = await import('../conductor-tools')
        const preview = conductorRemovePreview(p.data.workspaceId)
        return preview
          ? { ok: true, result: preview }
          : fail('not-found', 'no Conductor in this project')
      }
      case 'conductor.bulkDelete': {
        const p = conductorBulkDelete.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { bulkForPhone } = await import('../conductor-cleanup')
        const a = p.data
        if ('triage' in a) return { ok: true, result: { ok: bulkForPhone.triage(a.triage) } }
        if ('undo' in a) return { ok: true, result: { ok: bulkForPhone.undo(a.undo) } }
        // 'gone': answered on the Mac or another phone, or it ran out. 'checking': its work is not
        // saved yet. Either way nothing is deleted by this answer, and the phone says so.
        return { ok: true, result: { answer: bulkForPhone.answer(a.answer, a.ids) } }
      }
      case 'conductor.remove': {
        const p = conductorGet.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorRemove } = await import('../conductor-tools')
        const r = await conductorRemove(p.data.workspaceId)
        return r.ok
          ? { ok: true, result: { running: r.running } }
          : fail('not-found', r.error ?? 'no Conductor in this project')
      }
      case 'conductor.restore': {
        const p = conductorGet.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorRestore } = await import('../conductor-tools')
        return { ok: true, result: { restored: conductorRestore(p.data.workspaceId) } }
      }
      case 'conductor.messages': {
        const p = conductorMessages.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorMessagesFor } = await import('../conductor-tools')
        const messages = conductorMessagesFor(p.data.chatId)
        return messages
          ? { ok: true, result: { messages } }
          : fail('not-found', 'not a Conductor session')
      }
      case 'conductor.seen': {
        const p = conductorSeen.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        // The phone read this chat: the same mark the Mac window leaves (only Conductor chats are kept).
        const { noteSeen } = await import('../conductor-tools')
        noteSeen(p.data.chatId)
        return { ok: true, result: {} }
      }
      case 'conductor.group': {
        const p = conductorGroup.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        // The person's own change from the phone (Move to group, New group, Rename, Delete).
        const { changeGroups, parseGroupAction, conductorStateFor } =
          await import('../conductor-tools')
        const a = parseGroupAction(p.data.action)
        if (!a) return fail('bad-params', 'unknown group action')
        if (!conductorStateFor(p.data.workspaceId))
          return fail('not-found', 'no Conductor in this project')
        const r = changeGroups(p.data.workspaceId, a, 'person')
        return r.ok ? { ok: true, result: { groups: r.groups } } : fail('bad-params', r.why)
      }
      case 'conductor.send': {
        const p = conductorSend.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorMessagesFor } = await import('../conductor-tools')
        if (!conductorMessagesFor(p.data.chatId))
          return fail('not-found', 'not a Conductor session')
        // "Sign in" on an agent that waits on an expired sign-in: the sign-in window opens on the
        // Mac (a phone cannot sign a Mac's CLI in); the message is sent again once it is through.
        if (await phoneSignIn(p.data.chatId, p.data.text)) return { ok: true, result: {} }
        // An answer to the agent's open question is claimed first (main/asks.ts), so a phone and a
        // Mac copy can never both answer it.
        const { pendingAskOf } = await import('../conductor-tools')
        const open = pendingAskOf(p.data.chatId)
        if (open && !p.data.images?.length) {
          const { ledger } = await import('../asks')
          const a = await ledger.answer(
            { chatId: p.data.chatId, at: null, spec: open, open: true },
            p.data.text,
            {
              via: 'phone',
              deliver: true
            }
          )
          if (a.ok) return { ok: true, result: {} }
          return a.error
            ? fail('unavailable', a.error)
            : fail('gone', 'that question was answered already')
        }
        const r = p.data.images?.length
          ? await sendFromCard(p.data.chatId, p.data.text, p.data.images)
          : await askFromDot(p.data.chatId, p.data.text)
        return r.ok ? { ok: true, result: {} } : fail('unavailable', r.error ?? 'could not send')
      }
      case 'dictation.cleanup': {
        // The phone's dictation, tidied like the Mac's (shared/dictation-cleanup.ts): the Mac holds
        // the Claude accounts, the phone sends text, never audio. See ./dictation-rpc.ts.
        const { dictationCleanupRpc } = await import('./dictation-rpc')
        const { cleanup } = await import('../dictation')
        const r = await dictationCleanupRpc(params, {
          setting: () => kvGet('cove.dictation.cleanup'),
          cleanup
        })
        return r.ok ? r : fail(r.code, r.message)
      }
      case 'asks.views': {
        const list = (params as { asks?: unknown })?.asks
        if (!Array.isArray(list)) return fail('bad-params', 'asks: a list')
        const { ledger, askRequest } = await import('../asks')
        const views = list.slice(0, 200).map((x) => {
          const req = askRequest(x)
          try {
            return req ? ledger.viewOf(req) : { state: 'open' }
          } catch {
            return { state: 'open' }
          }
        })
        return { ok: true, result: { views } }
      }
      case 'asks.answer': {
        const { ledger, askRequest } = await import('../asks')
        const req = askRequest(params)
        const text = (params as { text?: unknown })?.text
        if (!req || typeof text !== 'string' || !text.trim())
          return fail('bad-params', 'chatId, spec and text')
        if (await phoneSignIn(req.chatId, text))
          return { ok: true, result: { view: { state: 'open' } } }
        // `deliver`: answered from a notification (iOS notification actions), with no chat open to
        // send it in: the Mac sends it to the agent itself, once the question is claimed.
        const deliver = (params as { deliver?: unknown })?.deliver === true
        if (deliver) {
          // A button on a notification answers only a question nobody has said anything to since:
          // otherwise the conversation moved on, and the app (where the person sees it) decides.
          if (
            typeof req.at !== 'number' ||
            personWroteAfter(tailChatEvents(req.chatId, 120), req.at, isSystemNotice)
          )
            return fail('gone', 'the conversation moved on since this notification')
        }
        const a = await ledger.answer(req, text.slice(0, 20_000), { via: 'phone', deliver })
        if (a.ok) return { ok: true, result: { route: a.route, view: a.view } }
        return a.error
          ? fail('unavailable', a.error)
          : fail('gone', 'that question was answered already')
      }
      case 'conductor.session': {
        const p = conductorSession.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorSessionAction } = await import('../conductor-tools')
        const done = await conductorSessionAction(p.data.workspaceId, p.data.chatId, p.data.action)
        if (done) return { ok: true, result: {} }
        return p.data.action === 'close'
          ? fail(
              'unavailable',
              'it still has work that is not saved or merged: close it on the Mac'
            )
          : fail('not-found', 'no such session')
      }
      case 'conductor.memory': {
        const p = conductorMemory.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorMemoryFor, conductorForgetFor } = await import('../conductor-tools')
        if (p.data.forget) conductorForgetFor(p.data.workspaceId, p.data.forget)
        const entries = conductorMemoryFor(p.data.workspaceId)
        return entries
          ? { ok: true, result: { entries } }
          : fail('not-found', 'no Conductor in this project')
      }
      case 'conductor.rules': {
        const p = conductorRules.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorRulesFor, conductorRuleAction } = await import('../conductor-tools')
        const d = p.data
        if (d.action) {
          const r =
            d.action === 'add'
              ? conductorRuleAction(
                  {
                    action: 'add',
                    scope: d.scope === 'global' ? '' : d.workspaceId,
                    text: d.text ?? ''
                  },
                  'phone'
                )
              : d.action === 'update'
                ? conductorRuleAction(
                    { action: 'update', id: d.id ?? '', text: d.text, enabled: d.enabled },
                    'phone'
                  )
                : conductorRuleAction({ action: d.action, id: d.id ?? '' }, 'phone')
          if (!r.ok) return fail('bad-params', r.error ?? 'could not change the rule')
        }
        const rules = conductorRulesFor(d.workspaceId).map((r) => ({
          id: r.id,
          scope: r.scope === '' ? 'global' : 'project',
          text: r.text,
          enabled: r.enabled,
          source: r.source
        }))
        return { ok: true, result: { rules } }
      }
      // Every project's Conductor row for the sidebar: how many agents, how many need you. No git.
      case 'conductor.overview': {
        const { conductorOverview } = await import('../conductor-tools')
        return { ok: true, result: { projects: conductorOverview() } }
      }
      // A picture an agent sent, as a phone-sized JPEG. Only one the session's own list carries:
      // this is not a way to read any file of the Mac.
      case 'conductor.image': {
        const p = conductorImage.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorStateFor, decisionsFor } = await import('../conductor-tools')
        const session = conductorStateFor(p.data.workspaceId)?.sessions.find(
          (x) => x.chatId === p.data.chatId
        )
        // Its pictures: the ones it made lately, and the ones shown with its open question.
        const mine =
          session?.images?.includes(p.data.path) ||
          session?.askImages?.some((im) => im.src === p.data.path) ||
          // The Conductor's own question: it is no agent, and stands in the list all the same.
          decisionsFor(p.data.workspaceId)?.open.some(
            (d) => d.main && d.chatId === p.data.chatId && d.askImages?.some((im) => im.src === p.data.path)
          )
        if (!mine) return fail('not-found', 'not one of its pictures')
        if (!IMAGE_TYPES[extname(p.data.path).toLowerCase()])
          return fail('not-found', 'that picture is not on this Mac')
        // Its file gone (the agent's worktree cleaned up): the copy kept when it was reported.
        const file = existsSync(p.data.path) ? p.data.path : keptShownImage(p.data.path)
        if (!file) return fail('not-found', 'that picture is not on this Mac')
        // The window's own limit: it is decoded on the main thread.
        if (statSync(file).size > PICTURE_MAX_BYTES) return fail('not-found', 'that picture is too large to send')
        return { ok: true, result: readForPhone(file, p.data.path) }
      }
      case 'conductor.merge': {
        const p = conductorMerge.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { conductorMergeFor } = await import('../conductor-tools')
        const r = await conductorMergeFor(p.data.workspaceId, p.data.chatId)
        return r.ok
          ? { ok: true, result: r.stays ? { stays: r.stays } : {} }
          : fail('unavailable', r.error ?? 'could not merge')
      }
      case 'today.get': {
        const p = todayGet.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const next = new Date(`${p.data.date}T12:00:00`)
        next.setDate(next.getDate() + 1)
        const to = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`
        return {
          ok: true,
          result: {
            date: p.data.date,
            // Of an event's notes the phone shows the first line.
            events: listCalendarEvents(p.data.date, to).map((e) => ({
              ...e,
              notes: (e.notes ?? '').trimStart().split('\n', 1)[0].slice(0, 300)
            })),
            cards: todayCards(openCards())
          }
        }
      }
      case 'today.hand': {
        const p = todayHand.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (isMoreLine(p.data.cardId)) return fail('not-found', MORE_LINE_WORDS)
        const r = await handCard(p.data.cardId)
        if (!r.ok) return fail('unavailable', r.error)
        pushChats()
        return { ok: true, result: { chatId: r.chatId, workspaceId: r.workspaceId } }
      }
      case 'today.ask': {
        const p = todayAsk.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const r = await todayAsk_(p.data.text)
        if (!r.ok) return fail('unavailable', r.error)
        pushChats()
        return { ok: true, result: { chatId: r.chatId, workspaceId: r.workspaceId } }
      }
      // Save for later: the same list as the Mac's composer.
      case 'saved.list': {
        const p = chatId.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        return { ok: true, result: listSaved(p.data.chatId) }
      }
      case 'saved.add': {
        const p = savedAdd.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
        return { ok: true, result: addSavedPrompt(p.data.chatId, p.data.text) }
      }
      case 'saved.remove': {
        const p = savedRemove.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        return { ok: true, result: removeSavedPrompt(p.data.chatId, p.data.id) }
      }
      // The prompt library: the same list as the Mac's, and nothing but the list.
      case 'prompts.list':
      case 'prompts.get':
      case 'prompts.save':
      case 'prompts.remove':
      case 'prompts.restore':
      case 'prompts.used':
      case 'prompts.examples':
        return libraryRpc(method, params)
      // Settings → Skills on the phone: what the Mac's agent can run.
      case 'skills.list': {
        const p = skillsList.safeParse(params ?? {})
        if (!p.success) return fail('bad-params', p.error.message)
        const ws = p.data.workspaceId ? getWorkspace(p.data.workspaceId) : undefined
        return { ok: true, result: discoverSkills(ws?.path, p.data.provider ?? 'claude') }
      }
      case 'routines.list':
        return { ok: true, result: listRoutines() }
      case 'routines.runNow': {
        const p = routineRun.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const r = listRoutines().find((x) => x.id === p.data.id)
        if (!r) return fail('not-found', 'no such routine')
        void runRoutine(r)
        return { ok: true }
      }
      case 'board.list': {
        const p = boardList.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        return { ok: true, result: boardForPhone(listCards(p.data.workspaceId), undefined, phone) }
      }
      case 'board.add': {
        const p = boardAdd.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getWorkspace(p.data.workspaceId)) return fail('not-found', 'no such project')
        const card = addCard(p.data.workspaceId, p.data.title, {
          body: p.data.body,
          status: p.data.status
        })
        broadcastToWindows('board:changed', { workspaceId: p.data.workspaceId })
        return { ok: true, result: card }
      }
      case 'board.update': {
        const p = boardUpdate.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { id, ...patch } = p.data
        const now = patch.body === undefined ? undefined : getCard(id)
        if (now && patch.body !== undefined) {
          const body = bodyFromPhone(now, patch.body, phone)
          if (body === null) return fail('unavailable', CUT_WORDS)
          // The store cuts what is over: that would be the end of the text, which the phone may never have shown.
          if (body.length > CARD_BODY_MAX) return fail('unavailable', tooLongWords(body.length))
          patch.body = body
        }
        const card = updateCard(id, patch)
        if (!card) return fail('not-found', 'no such card')
        broadcastToWindows('board:changed', { workspaceId: card.workspaceId })
        sentWhole(phone, card.id)
        return { ok: true, result: card }
      }
      case 'board.move': {
        const p = boardMove.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (isMoreLine(p.data.id)) return fail('not-found', MORE_LINE_WORDS)
        const card = moveCard(p.data.id, p.data.status, p.data.beforeId ?? null)
        if (!card) return fail('not-found', 'no such card')
        broadcastToWindows('board:changed', { workspaceId: card.workspaceId })
        sentWhole(phone, card.id)
        return { ok: true, result: card }
      }
      case 'routines.setEnabled': {
        const p = routineEnable.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!listRoutines().some((r) => r.id === p.data.id))
          return fail('not-found', 'no such routine')
        setRoutineEnabled(p.data.id, p.data.enabled)
        broadcastToWindows('routines:changed')
        return { ok: true }
      }
      case 'browser.open': {
        const p = browserOpen.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const pane = paneFor(p.data.chatId)
        if (!pane) return fail('not-found', 'no such chat')
        // The Mac may be showing another chat (or nothing): give this one a
        // live-but-hidden pane, the same one the window adopts when it opens
        // the chat, so the page is already there.
        if (!getPaneWebContents(pane)) {
          const win = BrowserWindow.getAllWindows()[0]
          if (!win) return fail('unavailable', 'Superagent has no window open')
          ensureBackgroundPane(win, pane)
        }
        // Composited only for the navigation itself. Screenshots park it again
        // when they need to; leaving it parked is what put a desktop-width page
        // in the Mac's window.
        ensureCompositing(pane)
        try {
          // Quiet: the phone is opening a page for you to watch there, which
          // must not pop the browser open on the Mac.
          const url = await auto.navigate(pane, p.data.url, { quiet: true })
          // Warm the pane up before answering, not after: the first real
          // browser.screenshot call pays for attaching the CDP debugger AND
          // the pane's first successful paint, both one-time costs — which is
          // exactly what made the phone's first picture slow. Paying that
          // cost here instead, on a capture that's thrown away rather than
          // sent, means the phone's own pull (which follows this call) lands
          // on an already-warm pane. No extra image ever reaches the phone.
          await auto.screenshot(pane, { quiet: true }).catch(() => {})
          return { ok: true, result: { url } }
        } finally {
          releaseCompositing(pane)
        }
      }
      case 'accounts.list': {
        const p = accountsList.safeParse(params ?? {})
        if (!p.success) return fail('bad-params', p.error.message)
        // Fresh numbers when they can be had quickly; what is known otherwise.
        await Promise.race([refreshUsage(), new Promise((r) => setTimeout(r, 6000))])
        const chat = p.data.chatId ? getChat(p.data.chatId) : null
        const result: WireAccounts = {
          claude: listAccounts('claude'),
          codex: listAccounts('codex'),
          antigravity: listAccounts('antigravity'),
          // With no chat, the account a new chat would start on — what the
          // Mac's sidebar foot shows then, and the phone's too.
          current: chat
            ? accountForChat(getChatProvider(chat.id), chat.id).id
            : accountForChat(toProvider(kvGet('cove.provider')), undefined).id
        }
        return { ok: true, result }
      }
      case 'accounts.pick': {
        const p = accountsPick.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const chat = getChat(p.data.chatId)
        if (!chat) return fail('not-found', 'no such chat')
        const provider = getChatProvider(chat.id)
        if (!listAccounts(provider).some((a) => a.id === p.data.accountId))
          return fail('not-found', "that account is not one this chat's agent can use")
        pickChatAccount(chat.id, p.data.accountId)
        // A window with the chat open restarts its agent on it when idle, as
        // it does for a pick made at the Mac; otherwise the next start uses it.
        broadcastToWindows('accounts:picked', { chatId: chat.id, accountId: p.data.accountId })
        broadcastToWindows('accounts:changed')
        return { ok: true, result: { ok: true } }
      }
      case 'browser.choices': {
        const p = chatId.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const chat = getChat(p.data.chatId)
        if (!chat) return fail('not-found', 'no such chat')
        const scope = `${chat.workspaceId}::${chat.id}`
        // The Computer's own chat drives the desktop's browser, whatever is
        // picked: offer nothing rather than a choice that does nothing.
        const fixed = chat.workspaceId === DESKTOP_WORKSPACE_ID
        const result: WireBrowserChoices = {
          current: fixed ? 'builtin' : browserFor(scope),
          browsers: fixed ? [] : installedBrowsers()
        }
        return { ok: true, result }
      }
      case 'browser.set': {
        const p = browserSet.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const chat = getChat(p.data.chatId)
        if (!chat) return fail('not-found', 'no such chat')
        if (chat.workspaceId === DESKTOP_WORKSPACE_ID)
          return fail('unavailable', 'this conversation always uses the built-in browser')
        // Not opened now: nobody may be at the Mac, and a browser window
        // appearing there for a choice made on a phone helps no one. It starts
        // on the agent's first step in it.
        const r = await switchBrowser(`${chat.workspaceId}::${chat.id}`, p.data.id, {
          userInitiated: true
        })
        if (!r.ok) return fail('unavailable', r.error)
        return { ok: true }
      }
      case 'browser.screenshot': {
        const p = browserShot.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const pane = paneFor(p.data.chatId)
        if (!pane) return fail('not-found', 'no such chat')
        const wc = getPaneWebContents(pane)
        if (!wc || wc.isDestroyed() || !/^https?:/i.test(wc.getURL()))
          return fail('unavailable', 'the browser is not open for this conversation')
        // Park it in the tree only for as long as the capture needs, and put it
        // back however that goes. A pane left composited keeps the page at
        // desktop width in the Mac's window.
        ensureCompositing(pane)
        try {
          const png = await withTimeout(
            // Quiet: a mirror frame, not the agent browsing (see automation.ts).
            auto.screenshot(pane, { quiet: true }),
            8000,
            'the browser did not produce a frame'
          )
          const shot = shrinkShot(wc, png, mirrorShotWidth(p.data.maxWidth))
          const frame = frameIsNew('browser:' + p.data.chatId, shot.jpeg, p.data.have)
          if (!frame.wanted) {
            return {
              ok: true,
              result: { ...shot, jpeg: '', unchanged: true, digest: frame.digest }
            }
          }
          return { ok: true, result: { ...shot, digest: frame.digest } }
        } finally {
          releaseCompositing(pane)
        }
      }
      case 'sim.screenshot': {
        const p = simShot.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const udid = openSimulators().find((x) => x.chatId === p.data.chatId)?.udid
        if (!udid) return fail('not-found', 'no simulator open for this conversation')
        const url = await withTimeout(
          simStill(udid),
          20000,
          'the simulator did not produce a frame'
        )
        if (!url) return fail('unavailable', 'the simulator did not produce a frame')
        const device = await deviceLabel(udid)
        const frame = frameIsNew('sim:' + p.data.chatId, url, p.data.have)
        if (!frame.wanted) {
          return {
            ok: true,
            result: { udid, device, url: '', unchanged: true, digest: frame.digest }
          }
        }
        return { ok: true, result: { udid, device, url, digest: frame.digest } }
      }
      case 'sim.input': {
        const p = simInput.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const udid = openSimulators().find((x) => x.chatId === p.data.chatId)?.udid
        if (!udid) return fail('not-found', 'no simulator open for this conversation')
        const res = await sendSimInput(udid, p.data.action as never)
        return res.ok ? { ok: true, result: {} } : fail('unavailable', res.error ?? 'input failed')
      }
      case 'browser.nav': {
        const p = browserNav.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const pane = paneFor(p.data.chatId)
        const wc = pane ? getPaneWebContents(pane) : undefined
        if (!wc || wc.isDestroyed())
          return fail('unavailable', 'the browser is not open for this conversation')
        if (p.data.action === 'back') wc.navigationHistory.goBack()
        else if (p.data.action === 'forward') wc.navigationHistory.goForward()
        else {
          // Bypasses the cache — see the desktop's own reload for why: this
          // pane is always a dev server or a page the agent just edited, and a
          // cached reload can silently serve back the stale response it just
          // cached, from the phone exactly as much as from the Mac.
          if (wc.isLoading()) wc.stop()
          wc.reloadIgnoringCache()
        }
        return { ok: true }
      }
      case 'browser.input': {
        // Only a paired phone gets here (session.ts answers nothing before
        // hello), and only into the pane of a conversation that exists.
        const p = browserInputParams.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
        const pane = paneFor(p.data.chatId)
        const wc = pane ? getPaneWebContents(pane) : undefined
        if (!pane || !wc || wc.isDestroyed() || !/^https?:/i.test(wc.getURL()))
          return fail('unavailable', 'the browser is not open for this conversation')
        // The picture of a conversation browsing in Brave or Chrome is that
        // browser's tab, not this pane: a tap here would land somewhere else.
        if (externalBrowserForPane(pane))
          return fail('unavailable', 'this conversation browses in your own browser; use it there')
        // Painting for a few seconds after the last touch, so what it did is
        // in the next picture (a parked pane paints nothing).
        holdCompositing(pane, PHONE_INPUT_HOLD_MS)
        const size = paneViewSize(pane)
        if (!size || size.width < 2 || size.height < 2)
          return fail('unavailable', 'the browser is not laid out yet')
        if (p.data.action.type === 'click' && p.data.action.button === 'right')
          skipNativeMenuFor(wc)
        // The phone's taps are not someone at this Mac's keyboard (keyboard-owner.ts).
        const played = playingInput(pane)
        try {
          await deliverBrowserInput(pane, wc, size, p.data.action)
        } finally {
          played()
        }
        return { ok: true, result: {} }
      }
      case 'files.list': {
        const p = fileList.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const root = rootFor(p.data)
        if (!root) return fail('not-found', 'no such project')
        return { ok: true, result: { root, files: listProjectFiles(root, 8000) } }
      }
      case 'files.read': {
        const p = fileRead.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const root = rootFor(p.data)
        if (!root) return fail('not-found', 'no such project')
        const abs = fileForPhone(root, p.data.path, p.data.chatId)
        if (!abs) return fail('bad-params', 'that path is outside the project')
        return { ok: true, result: readForPhone(abs, p.data.path) }
      }
      case 'chat.upload': {
        const p = chatUpload.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        // A slice sent again (the phone's link fell, or the answer was lost) after the
        // file was already whole gets the same answer, not a new upload that never ends.
        const again = finishedUploads.get(p.data.uploadId)
        if (again) return { ok: true, result: await again.result }
        const done = takeUploadChunk(p.data)
        if (!done) return { ok: true, result: {} }
        const result = extractVideoFrames(done).then((frames) => ({
          path: done,
          size: statSync(done).size,
          frames
        }))
        finishedUploads.set(p.data.uploadId, { at: Date.now(), result })
        return { ok: true, result: await result }
      }
      case 'chat.image': {
        const p = chatImage.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const found = readThumbnail(p.data.messageId, p.data.index)
        if (!found) return fail('not-found', 'no thumbnail for that image')
        return {
          ok: true,
          result: { messageId: p.data.messageId, index: p.data.index, ...found }
        }
      }
      case 'project.icon': {
        const p = projectIcon.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const override = kvGet(iconKvKey(p.data.workspaceId))
        if (override) return { ok: true, result: { source: 'custom', dataUri: override } }
        return { ok: true, result: detectProjectIcon(p.data.path) }
      }
      case 'background.list': {
        const p = chatId.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        return { ok: true, result: listBackgroundTasks(p.data.chatId) }
      }
      case 'background.stop': {
        const p = backgroundStop.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!stopBackgroundTask(p.data.chatId, p.data.toolUseId))
          return fail('not-found', 'that background process is no longer running')
        return { ok: true }
      }
      case 'files.pdfinfo': {
        const p = fileRead.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const root = rootFor(p.data)
        if (!root) return fail('not-found', 'no such project')
        const abs = resolveInside(root, p.data.path)
        if (!abs) return fail('bad-params', 'that path is outside the project')
        const info = await pdfInfo(abs, p.data.path)
        if (!info) return fail('not-found', 'that file is not there')
        return { ok: true, result: info }
      }
      case 'files.chunk': {
        const p = fileChunk.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const root = rootFor(p.data)
        if (!root) return fail('not-found', 'no such project')
        const abs = resolveInside(root, p.data.path)
        if (!abs) return fail('bad-params', 'that path is outside the project')
        const chunk = readChunk(abs, p.data.path, p.data.index)
        if (!chunk) return fail('not-found', 'no such slice of that file')
        return { ok: true, result: chunk }
      }
      case 'worktrees.list': {
        const p = workspaceId.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const root = getWorkspacePath(p.data.workspaceId)
        if (!root) return fail('not-found', 'no such project')
        // The same list the window's sidebar draws, paired with the chats that
        // are in them. Each is only meaningful against the other: a branch with
        // no conversation is a row you can still open, and a chat whose copy
        // has been merged away should say so rather than vanish.
        const rows = await listWorktrees(root)
        // From the store, not listChats(): the wire shape has no cwd, and the
        // cwd is what says which copy of the project a chat is in.
        const chats = listAllChats().filter((c) => c.workspaceId === p.data.workspaceId)
        const norm = (v: string): string => v.replace(/\/+$/, '')
        return {
          ok: true,
          result: rows.map((w) => {
            // The folder's own chat has no cwd, so it matched no worktree and
            // the main row came back with no conversation at all — the phone
            // then opened whichever chat was touched last, or made a new one.
            // It is the same chat the window puts on the project row.
            const here = chats.filter((c) =>
              w.main ? !c.cwd && !isPendingBranch(c.id) : c.cwd && norm(c.cwd) === norm(w.path)
            )
            // An incognito chat is the Mac's only: the copy it works in is a row without a conversation.
            const chat = here.find((c) => c.incognito !== 1)
            return { ...w, chatId: chat?.id, chatTitle: chat?.title ?? undefined }
          })
        }
      }
      case 'git.branches': {
        const p = workspaceId.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const root = getWorkspacePath(p.data.workspaceId)
        if (!root) return fail('not-found', 'no such project')
        return { ok: true, result: await gitBranches(root) }
      }
      case 'git.checkout': {
        const p = gitCheckoutParams.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const root = getWorkspacePath(p.data.workspaceId)
        if (!root) return fail('not-found', 'no such project')
        const r = await gitCheckout(root, p.data.branch)
        if (!r.ok) return fail('unavailable', r.error || 'git refused')
        broadcastToWindows('projects:changed', {})
        return { ok: true, result: { branch: gitBranch(root) } }
      }
      case 'chat.search': {
        const p = chatSearch.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        return {
          ok: true,
          result: (await searchChats(p.data.query, p.data.limit ?? 30)).filter(
            (h) => h.workspaceId !== DESKTOP_WORKSPACE_ID
          )
        }
      }
      case 'workspace.add': {
        const p = workspaceAdd.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        // Under the home folder, or inside a project that is already open (a
        // repo nested in a folder-of-repos lives wherever that project does).
        const dir = insideHome(p.data.path) ?? insideProject(p.data.path)
        if (!dir || !existsSync(dir))
          return fail(
            'bad-params',
            'that folder is not under your home directory or an open project'
          )
        const added = addPhoneWorkspace(p.data, dir)
        if ('error' in added) return fail('not-found', added.error)
        const id = added.workspaceId
        broadcastToWindows('projects:changed', {})
        return { ok: true, result: { workspaceId: id, tree: listTree() } }
      }
      case 'workspace.createBrowser': {
        const p = browserCreate.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const id = createBrowserWorkspace(tabsGroupId(), 'New Tab', p.data.url)
        broadcastToWindows('projects:changed', {})
        return { ok: true, result: { workspaceId: id, tree: listTree() } }
      }
      case 'workspace.remove': {
        const p = idParam.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getWorkspace(p.data.id) || p.data.id === DESKTOP_WORKSPACE_ID)
          return fail('not-found', 'no such project')
        for (const c of listAllChats()) {
          if (c.workspaceId !== p.data.id) continue
          const s = findSessionByChat(c.id)
          if (s) stopAgent(s.id, 'phone: project removed')
        }
        deleteWorkspace(p.data.id)
        broadcastToWindows('projects:changed', {})
        pushChats()
        return { ok: true, result: { tree: listTree() } }
      }
      case 'workspace.rename': {
        const p = workspaceRename.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        // The same path as the Mac's sheet and the agents' tool: undo kept, every screen told.
        // Loaded when used: it pulls in Electron's window code, which the companion's tests do not have.
        const { setProjectLook } = await import('../project-look-ipc')
        const res = setProjectLook(p.data.id, { name: p.data.name })
        if (!res.ok) return fail(getWorkspace(p.data.id) ? 'bad-params' : 'not-found', res.why)
        return { ok: true, result: { tree: listTree() } }
      }
      case 'project.setLook': {
        const p = projectLook.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const { setProjectLook, undoLook } = await import('../project-look-ipc')
        const res = p.data.undo ? undoLook(p.data.id) : setProjectLook(p.data.id, { icon: p.data.icon ?? null })
        if (!res.ok) return fail(getWorkspace(p.data.id) ? 'bad-params' : 'not-found', res.why)
        return { ok: true, result: { tree: listTree() } }
      }
      case 'chat.move': {
        const p = chatMove.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!getChat(p.data.chatId)) return fail('not-found', 'no such chat')
        if (!getWorkspace(p.data.workspaceId)) return fail('not-found', 'no such project')
        const live = findSessionByChat(p.data.chatId)
        if (live) stopAgent(live.id, 'phone: chat moved')
        if (!moveChatToWorkspace(p.data.chatId, p.data.workspaceId))
          return fail('unavailable', 'a chat on its own branch stays with its project')
        markContextLost(p.data.chatId)
        broadcastToWindows('projects:changed', {})
        pushChats()
        return { ok: true }
      }
      case 'group.create': {
        const p = groupCreate.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const id = createGroup(p.data.name ?? 'New group')
        broadcastToWindows('projects:changed', {})
        return { ok: true, result: { groupId: id, tree: listTree() } }
      }
      case 'group.rename': {
        const p = groupRename.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!updateGroup(p.data.id, { name: p.data.name }))
          return fail('not-found', 'no such group')
        broadcastToWindows('projects:changed', {})
        return { ok: true, result: { tree: listTree() } }
      }
      case 'group.delete': {
        const p = idParam.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        if (!deleteGroup(p.data.id)) return fail('unavailable', 'the last group stays')
        broadcastToWindows('projects:changed', {})
        return { ok: true, result: { tree: listTree() } }
      }
      case 'fs.dirs': {
        const p = dirsParams.safeParse(params)
        if (!p.success) return fail('bad-params', p.error.message)
        const dir = insideHome(p.data.path ?? homedir())
        if (!dir) return fail('bad-params', 'only folders under your home directory')
        return { ok: true, result: { path: dir, dirs: listDirs(dir) } }
      }
      case 'screenshot.take':
        return fail('unavailable', 'use browser.screenshot')
      case 'device.presence':
      case 'chat.draft':
      case 'diagnostics.report':
        return { ok: true } // handled per connection in session.ts
      default:
        return fail('bad-params', `unknown method ${String(method)}`)
    }
  } catch (e) {
    return fail('internal', (e as Error).message)
  }
}

/**
 * The browser pane a conversation drives: per chat (`workspace::chat`) like the
 * desktop's, falling back to the workspace-level pane a browser project may use.
 */
function paneFor(chatId: string): string | null {
  const chat = getChat(chatId)
  if (!chat) return null
  const perChat = standingTab(`${chat.workspaceId}::${chatId}`)
  if (getPaneWebContents(perChat)) return perChat
  if (getPaneWebContents(chat.workspaceId)) return chat.workspaceId
  return perChat
}

function withTimeout<T>(p: Promise<T>, ms: number, why: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(why)), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      }
    )
  })
}

/** A PNG capture, resized and re-encoded so the whole frame fits the relay. */
/**
 * The digest of the last frame each mirror was sent. A mirror polls about once
 * a second; a page or a simulator that is not moving produced an identical
 * JPEG every time and every one of them crossed the relay. That is how a day's
 * byte budget went in an evening, and on the free plan it is also 4% of a
 * day's Durable Object requests for one person watching a still page.
 */
const lastFrameSent = new Map<string, string>()

/**
 * Whether this frame has to go, and which frame it is. `have` is what the
 * phone says it holds (see frameWanted); without it, the last frame sent for
 * that mirror decides.
 */
function frameIsNew(
  key: string,
  payload: string,
  have?: string
): { wanted: boolean; digest: string } {
  const digest = createHash('sha1').update(payload).digest('hex')
  const wanted = frameWanted(digest, have, lastFrameSent.get(key))
  lastFrameSent.set(key, digest)
  return { wanted, digest }
}

function shrinkShot(
  wc: Electron.WebContents,
  pngBase64: string,
  maxWidth: number
): WireBrowserShot {
  let img = nativeImage.createFromBuffer(Buffer.from(pngBase64, 'base64'))
  const size = img.getSize()
  if (size.width > maxWidth) img = img.resize({ width: maxWidth })
  let quality = 68
  let jpeg = img.toJPEG(quality)
  while (jpeg.length > MIRROR_IMAGE_BYTES && quality > 30) {
    quality -= 12
    jpeg = img.toJPEG(quality)
  }
  const out = img.getSize()
  return {
    url: bareAddress(wc.getURL()),
    title: bareText(wc.getTitle()),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    width: out.width,
    height: out.height,
    jpeg: jpeg.toString('base64')
  }
}

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.bmp': 'image/bmp'
}

/**
 * The file a files.read names: one in the project, or a picture from one of
 * this chat's replies wherever it is on the Mac (see replyImagePath).
 */
function fileForPhone(root: string, path: string, chatId?: string): string | null {
  return phoneFilePath(root, path, chatId ? (text) => agentSaidInChat(chatId, text) : undefined)
}

/** A project file in the shape a phone can show: text, a picture, or a size. */
function readForPhone(abs: string, rel: string): WireFileContent {
  let size = 0
  try {
    size = statSync(abs).size
  } catch {
    return { kind: 'binary', path: rel, size: 0 }
  }
  const type = IMAGE_TYPES[extname(abs).toLowerCase()]
  if (type) {
    let img = nativeImage.createFromPath(abs)
    if (img.isEmpty()) return { kind: 'binary', path: rel, size }
    if (img.getSize().width > 1200) img = img.resize({ width: 1200 })
    let quality = 80
    let jpeg = img.toJPEG(quality)
    while (jpeg.length > PHONE_IMAGE_BYTES && quality > 30) {
      quality -= 12
      jpeg = img.toJPEG(quality)
    }
    return {
      kind: 'image',
      path: rel,
      size,
      mediaType: 'image/jpeg',
      data: jpeg.toString('base64')
    }
  }
  // A PDF goes over whole, in slices: the phone renders it with PDFKit, which
  // keeps the text selectable and searchable — pictures of pages would not.
  if (extname(abs).toLowerCase() === '.pdf' && size > 0 && size <= FILE_CHUNK_MAX_BYTES) {
    return { kind: 'pdf', path: rel, size, chunks: Math.ceil(size / FILE_CHUNK_BYTES) }
  }
  const text = readTextFile(abs, 2 * 1024 * 1024)
  if (text === null) return { kind: 'binary', path: rel, size }
  // Counted as it goes: accents, emoji and escapes take several bytes a character.
  let shown = text.slice(0, PHONE_TEXT_BYTES)
  while (Buffer.byteLength(JSON.stringify(shown)) > PHONE_TEXT_WIRE_BYTES)
    shown = shown.slice(0, Math.floor(shown.length * 0.8))
  return { kind: 'text', path: rel, size, text: shown, truncated: shown.length < text.length }
}

/**
 * Files on their way from the phone to the agent, one slice at a time. Held in
 * memory until the last slice, then written where the agent can read them —
 * the same tmp home the desktop's own pasted attachments get. Anything a
 * phone abandons mid-upload ages out rather than accumulating.
 */
const pendingUploads = new Map<
  string,
  { name: string; at: number; dir: string; seen: Set<number> }
>()

/** Uploads made whole in the last 10 minutes, by id, with what the phone was told. */
const finishedUploads = new Map<
  string,
  { at: number; result: Promise<{ path: string; size: number; frames: string[] }> }
>()
function forgetOldUploads(now: number): void {
  for (const [id, f] of finishedUploads) if (now - f.at > 600_000) finishedUploads.delete(id)
}

/** A video the agent cannot watch: a few frames it can look at, when ffmpeg
 *  is on this Mac. Never throws and never takes long; no ffmpeg means none. */
const VIDEO_EXT = /\.(mov|mp4|m4v|webm|mkv|avi|3gp)$/i
async function extractVideoFrames(path: string): Promise<string[]> {
  if (!VIDEO_EXT.test(path)) return []
  const bin = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((b) =>
    existsSync(b)
  )
  if (!bin) return []
  const out = path.replace(/\.[^.]+$/, '') + '-frames'
  try {
    mkdirSync(out, { recursive: true })
    // One frame every ~N seconds, at most 6, scaled so the agent can read them.
    await promisify(execFile)(
      bin,
      [
        '-v',
        'error',
        '-i',
        path,
        '-vf',
        'fps=1/5,scale=768:-2',
        '-frames:v',
        '6',
        '-q:v',
        '4',
        join(out, 'frame-%02d.jpg')
      ],
      { timeout: 20_000 }
    )
    return readdirSync(out)
      .filter((f) => f.endsWith('.jpg'))
      .sort()
      .map((f) => join(out, f))
  } catch {
    return []
  }
}

function takeUploadChunk(c: {
  uploadId: string
  name: string
  index: number
  chunks: number
  data: string
}): string | null {
  // Age out anything a phone walked away from.
  const now = Date.now()
  forgetOldUploads(now)
  for (const [id, u] of pendingUploads)
    if (now - u.at > 120_000) {
      pendingUploads.delete(id)
      rmSync(u.dir, { recursive: true, force: true })
    }

  // Slices go to disk as they arrive (a video is hundreds of them): memory
  // holds one slice at a time, whatever the file's size.
  let u = pendingUploads.get(c.uploadId)
  if (!u) {
    const dir = mkdtempSync(join(tmpdir(), 'superagent-upload-'))
    u = { name: c.name, at: now, dir, seen: new Set() }
    pendingUploads.set(c.uploadId, u)
  }
  u.at = now
  if (c.index < c.chunks && !u.seen.has(c.index)) {
    writeFileSync(join(u.dir, `${c.index}.part`), Buffer.from(c.data, 'base64'))
    u.seen.add(c.index)
  }
  if (u.seen.size < c.chunks) return null
  pendingUploads.delete(c.uploadId)
  const dir = join(tmpdir(), 'superagent-uploads')
  mkdirSync(dir, { recursive: true })
  // The name is the phone's; the directory entry is ours.
  const safe =
    c.name
      .replace(/[/\\:\0]/g, '_')
      .replace(/\.\.+/g, '_')
      .slice(0, 120) || 'file'
  const path = join(dir, `${Date.now().toString(36)}-${safe}`)
  const fd = openSync(path, 'w')
  try {
    for (let i = 0; i < c.chunks; i++) writeSync(fd, readFileSync(join(u.dir, `${i}.part`)))
  } finally {
    closeSync(fd)
    rmSync(u.dir, { recursive: true, force: true })
  }
  return path
}

/** One slice of a file's bytes, base64. Read at an offset rather than loading
 *  the whole file, so a big PDF costs one chunk of memory, not all of it. */
function readChunk(abs: string, rel: string, index: number): WireFileChunk | null {
  let size = 0
  try {
    size = statSync(abs).size
  } catch {
    return null
  }
  if (size <= 0 || size > FILE_CHUNK_MAX_BYTES) return null
  const chunks = Math.ceil(size / FILE_CHUNK_BYTES)
  if (index >= chunks) return null
  const offset = index * FILE_CHUNK_BYTES
  const length = Math.min(FILE_CHUNK_BYTES, size - offset)
  const buf = Buffer.alloc(length)
  let fd: number | null = null
  try {
    fd = openSync(abs, 'r')
    readSync(fd, buf, 0, length, offset)
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
  return { path: rel, index, chunks, data: buf.toString('base64') }
}

/** A path a phone may name: absolute, under the home directory, no escapes. */
function insideHome(path: string): string | null {
  const home = resolve(homedir())
  const full = resolve(path.startsWith('~') ? home + path.slice(1) : path)
  return full === home || full.startsWith(home + sep) ? full : null
}

/** A path inside one of the open projects' folders, or null. */
function insideProject(path: string): string | null {
  const full = resolve(path)
  for (const w of getFullTree().flatMap((g) => g.workspaces)) {
    const root = resolve(w.path)
    if (full === root || full.startsWith(root + sep)) return full
  }
  return null
}

/** Visible sub-folders of one directory, repos flagged, as the Mac's picker would show. */
function listDirs(dir: string): WireDir[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name))
      .map((e) => {
        const path = `${dir}${sep}${e.name}`
        return { name: e.name, path, repo: existsSync(`${path}${sep}.git`) }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 400)
  } catch {
    return []
  }
}
const SKIP_DIRS = new Set([
  'node_modules',
  'Library',
  'Applications',
  'Music',
  'Movies',
  'Pictures'
])

/**
 * The sidebar, as the phone sees it — same rows in the same order: the
 * Computer entry first, then the browser tabs group, then every project group
 * with each project's nested repos.
 */
/**
 * The Mac's splits, for the phone's grid: the saved rows under Splits, each with
 * the conversations in it that still exist. The window keeps them in
 * localStorage, mirrored to the store, so this reads what the window last saved.
 */
export function listSplits(): {
  id: string
  name?: string
  tiles: { workspaceId: string; chatId: string }[]
}[] {
  let raw: unknown
  try {
    raw = JSON.parse(kvGet('cove.splits') || '[]')
  } catch {
    return []
  }
  if (!Array.isArray(raw)) return []
  const out: { id: string; name?: string; tiles: { workspaceId: string; chatId: string }[] }[] = []
  for (const s of raw as { id?: unknown; name?: unknown; tiles?: unknown }[]) {
    if (!s || typeof s.id !== 'string' || !Array.isArray(s.tiles)) continue
    const tiles = (s.tiles as { ws?: unknown; chat?: unknown }[])
      .filter((t) => t && typeof t.ws === 'string' && typeof t.chat === 'string' && getChat(t.chat))
      .map((t) => ({ workspaceId: t.ws as string, chatId: t.chat as string }))
    if (tiles.length < 2) continue
    out.push({
      id: s.id,
      ...(typeof s.name === 'string' && s.name.trim() ? { name: s.name.trim() } : {}),
      tiles
    })
  }
  return out
}

/** A short stamp of a project's icon override, so the phone knows when to fetch it again. */
export function iconRev(dataUri: string | null | undefined): string {
  if (!dataUri) return ''
  let h = 2166136261
  for (let i = 0; i < dataUri.length; i += 7) h = Math.imul(h ^ dataUri.charCodeAt(i), 16777619)
  return `${(h >>> 0).toString(36)}${dataUri.length.toString(36)}`
}

export function listTree(): WireGroup[] {
  const statuses = workspaceStatuses()
  const groups: WireGroup[] = getFullTree().map((g) => ({
    id: g.id,
    name: g.name,
    color: g.color,
    workspaces: g.workspaces.map((w) => ({
      id: w.id,
      name: w.name,
      path: w.path,
      kind: w.kind,
      status: statuses.get(w.id) ?? 'idle',
      branch: w.kind === 'app' ? gitBranch(w.path) : null,
      browserUrl: w.browserUrl ?? null,
      subrepos: w.kind === 'app' ? gitSubrepos(w.path) : [],
      iconRev: iconRev(kvGet(iconKvKey(w.id))),
      spaceId: w.spaceId ?? undefined,
      ...(w.archivedAt != null ? { archived: true } : {})
    }))
  }))
  // The Computer row exists on the Mac from its first click; a phone may be first.
  ensureDesktopWorkspace()
  const computer = getWorkspace(DESKTOP_WORKSPACE_ID)
  if (computer) {
    groups.unshift({
      id: 'computer',
      name: 'Computer',
      color: '',
      workspaces: [
        {
          id: DESKTOP_WORKSPACE_ID,
          name: 'Computer',
          path: computer.path,
          kind: 'desktop',
          status: statuses.get(DESKTOP_WORKSPACE_ID) ?? 'idle',
          branch: null,
          browserUrl: null,
          subrepos: []
        }
      ]
    })
  }
  // The tabs group keeps its internal name; the phone labels it like the Mac does.
  return groups.map((g) => (g.name === TABS_GROUP ? { ...g, name: TABS_GROUP } : g))
}

export function listChats(): WireChat[] {
  // An incognito chat is the Mac's only: the phone is never told it exists.
  // A list must never fail for a missing mark: no marks, then every chat is an ordinary one.
  let marks: ReturnType<typeof conductorMarks>
  try {
    marks = conductorMarks(getDb())
  } catch {
    marks = new Map()
  }
  return listAllChats()
    .filter((c) => c.incognito !== 1)
    .map((c) => ({
      ...marks.get(c.id),
      id: c.id,
      workspaceId: c.workspaceId,
      title: c.title,
      updatedAt: c.updatedAt,
      pinned: Boolean(c.pinned),
      pinnedAt: c.pinnedAt,
      ...(c.archivedAt != null ? { archived: true } : {}),
      live: isChatActive(c.id),
      preview: lastChatPreview(c.id),
      provider: getChatProvider(c.id),
      cwd: c.cwd ?? '',
      pending: isPendingBranch(c.id),
      loop: loopFor(c.id),
      favorite: Boolean(c.favorite),
      favoriteAt: c.favoriteAt ?? null,
      // Only the Computer row's chats carry their own workspace; a project's follow the project.
      spaceId: c.workspaceId === DESKTOP_WORKSPACE_ID ? (c.spaceId ?? undefined) : undefined
    }))
}

/**
 * Send a prompt into a chat, starting its agent first if nothing is running —
 * the same options the window would have used, read from the store.
 */
/**
 * Message ids this Mac has already accepted from a phone. A phone whose ack
 * never arrives — a dropped frame, a reconnect, the relay hiccuping — retries
 * the SAME message (same localId), and without this the Mac appended it to the
 * transcript AND handed it to the agent again, every retry: duplicate bubbles
 * and, worse, the agent doing the same work several times ("spamming"). A
 * repeat now acks success and does nothing else. Recorded only on a send that
 * actually went in, so a genuinely failed send still retries.
 *
 * (This was removed once on a wrong call — a duplicate stored under one id was
 * read as a mere rendering glitch. It is not: the second store is this bug.)
 *
 * Of one chat: the same id sent to another chat is not a repeat. Answered as one, the phone said
 * the words were in a chat that never got them.
 */
const sendKey = (chatId: string, localId: string): string => `${chatId}\n${localId}`
const seenSendIds = new Map<string, true>()
function noteSent(chatId: string, localId: string): void {
  seenSendIds.set(sendKey(chatId, localId), true)
  if (seenSendIds.size > 2000) {
    const oldest = seenSendIds.keys().next().value
    if (oldest) seenSendIds.delete(oldest)
  }
}

/** A message on its way in goes before what waits: it may stop the running agent and start another. */
export async function sendToChat(p: Parameters<typeof sendToChatNow>[0]): Promise<Awaited<RpcResult>> {
  const release = phoneQueue.hold(p.chatId)
  try {
    return await sendToChatNow(p)
  } finally {
    release()
  }
}

async function sendToChatNow(
  p: ChatSendParams & { source?: 'superagent'; via?: 'conductor' | 'agent'; silent?: boolean; mayGo?: () => boolean; nth?: number; place?: number }
): Promise<Awaited<RpcResult>> {
  // Held while the chat is being deleted: it goes on if the chat stays, and finds it gone if not.
  if (isBeingDeleted(p.chatId)) await deleteSettled(p.chatId)
  const chat = getChat(p.chatId)
  if (!chat) return fail('not-found', 'no such chat')
  // A slash command typed into a Conductor's box from the phone: /compact goes on bare (agent.ts);
  // the other built-ins are answered here and never reach the model (shared/conductor-slash.ts).
  if (!p.source && !p.silent) {
    const slash = parseConductorSlash(p.text)
    if (slash?.kind === 'local' && conductorOfMain(getDb(), chat.id)) {
      record(chat.id, { kind: 'notice', text: slash.reply })
      broadcastToWindows('chat:notice', { chatId: chat.id, text: slash.reply })
      return { ok: true, result: { handled: 'slash' } }
    }
    // Mid-turn a /compact would reach the CLI as an interjection: it goes when the turn ends.
    if (slash?.kind === 'compact' && isGenerating(chat.id) && conductorOfMain(getDb(), chat.id)) {
      addQueuedSend(chat.id, compactText(slash))
      record(chat.id, { kind: 'notice', text: COMPACT_QUEUED_NOTICE })
      return { ok: true, result: { queued: true } }
    }
  }
  // The first copy is still on its way in: answer with what becomes of it. A yes at once was wrong
  // when that one then failed: the phone let go of the words and nobody had them.
  const key = p.localId ? sendKey(chat.id, p.localId) : undefined
  const first = key ? sendingIds.get(key) : undefined
  if (first) {
    const r = await first
    return r.ok ? { ok: true, result: { duplicate: true } } : r
  }
  if (key && p.localId && (seenSendIds.has(key) || inLog(chat.id, p.localId))) {
    // Already accepted; the phone just never heard the ack. Say yes, do nothing.
    return { ok: true, result: { duplicate: true } }
  }
  const sending = sendToChatOnce(chat, p)
  if (!key) return await sending
  sendingIds.set(key, sending)
  try {
    return await sending
  } finally {
    sendingIds.delete(key)
  }
}

/**
 * A phone resends a message its link dropped under (same id), and the first copy may still be
 * starting its agent or cutting its branch: without this both went to the agent. The log check
 * covers a resend after this Mac restarted (seenSendIds is memory only).
 */
const sendingIds = new Map<string, Promise<Awaited<RpcResult>>>()
function inLog(chatId: string, localId: string): boolean {
  try {
    return tailChatTexts(chatId, 60).some((r) => {
      if (r.kind !== 'user') return false
      try {
        return (JSON.parse(r.data) as { id?: string }).id === localId
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

async function sendToChatOnce(
  chat: NonNullable<ReturnType<typeof getChat>>,
  p: ChatSendParams & { source?: 'superagent'; via?: 'conductor' | 'agent'; silent?: boolean; mayGo?: () => boolean; nth?: number; place?: number }
): Promise<Awaited<RpcResult>> {
  // Superagent's own "go on" (keep-going, stall / restart / slot-free resumes, limit carry-ons)
  // never reaches an agent that waits on the person: an open ask block, a NEEDS YOU line, an open
  // permission, or its question relayed and unanswered (2026-12-01, #124 answered its own "switch
  // the Wi-Fi to DHCP?" after a nudge). One gate here, so no path can skip it (person-wait.ts).
  const waiting = nudgeBlocked(chat.id, p.source)
  if (waiting) {
    agentLog(
      'nudge-held',
      chat.id.slice(0, 8),
      `waits on the person (${waiting}): ${p.text.slice(0, 80).replace(/\s+/g, ' ')}`
    )
    return fail('unavailable', `not sent: it waits on the person (${waiting})`)
  }
  // First message on a git project, or a folder of them: cut this chat its own
  // copy, named from what was asked for. Without it a chat from the phone runs in the project folder,
  // beside whatever else is working there.
  //
  // Only a chat that was opened as a NEW conversation, though. The chat in the
  // project folder has no cwd either, and branching it took the conversation
  // out from under the project row and left an empty one in its place — from
  // the phone, writing a message appeared to create a second chat.
  // A chat marked read-only (lazy-copy.ts) works in the project folder and gets its copy when it is
  // about to write (copy-on-write.ts). Only Claude and Antigravity have the hook that sees a write
  // coming; any other agent gets its copy now, as before.
  const lazyWait =
    !chat.cwd &&
    lazyState(chat.id) === 'wait' &&
    ['claude', 'antigravity'].includes(getChatProvider(chat.id))
  if (!chat.cwd && !lazyWait && lazyState(chat.id) === 'wait') clearLazyCopy(chat.id)
  if (lazyWait) {
    const ws = getWorkspace(chat.workspaceId)
    if (ws?.path) await snapshotSharedFolder(chat.id, ws.path)
  }
  if (!chat.cwd && !lazyWait && takePendingBranch(chat.id)) {
    const ws = getWorkspace(chat.workspaceId)
    if (ws && ws.kind !== 'browser' && copyKind(ws.path) !== null) {
      const cwd = await cutChatBranch(chat.id, ws.path, p.text)
      if (cwd) broadcastToWindows('projects:changed', {})
      // Read again: the cut gave the chat its own folder, and the agent below
      // starts in `chat.cwd`. Kept from before the cut, every new conversation
      // from the phone ran its agent in the project folder while the chat sat
      // on its new, empty branch.
      const cut = getChat(chat.id)
      // Deleted while its branch was being cut: nothing left to send to.
      if (!cut) return fail('not-found', 'no such chat')
      chat = cut
    }
  }
  // A kept copy (an open Done agent keeps its warm folder) is brought up to date before the next
  // message when nothing can be lost: clean and fully merged into the up-to-date main (warm-copy.ts).
  if (chat.cwd && !isGenerating(chat.id)) await refreshKeptCopy(chat.cwd)
  // The same hold for one that was on its way here (its copy being cut) when the delete began.
  if (isBeingDeleted(chat.id)) {
    await deleteSettled(chat.id)
    if (!getChat(chat.id)) return fail('not-found', 'no such chat')
  }
  // Taken back while the folder was brought up to date (a Stop, the person's own message): nothing
  // below waits, so what passes here arrives.
  if (p.mayGo && !p.mayGo()) return fail('unavailable', 'not sent: taken back')
  let session = findSessionByChat(p.chatId)
  // A different model or mode than the running agent's: restart it on the
  // same session, exactly as the desktop does when its pickers change.
  //
  // Only a model or mode that belongs to THIS chat's agent counts. The phone keeps the
  // model it last picked, from whichever agent that was, and sent it on every message:
  // a Gemini model on a Claude chat never took effect (the session starts without it),
  // so the next message differed again and the session was stopped and restarted each
  // time, killing whatever the agent had running in the background (its monitors:
  // "didn't finish before the previous session ended", 2026-11-27).
  //
  // An app somebody else made runs shut in, whatever is asked (startAgent): only what it would really
  // start on counts. The phone sends its own mode with every message, and each one stopped the turn
  // before it, unfinished (2026-12-28).
  const shutIn = !!receivedChatScope(chat.id)
  // It is Claude's from the first message on: named only once it ran, the next one saw another model.
  if ((shutIn || onlyClaude(chat.id)) && getChatProvider(chat.id) !== 'claude') setChatProvider(chat.id, 'claude')
  const sessionProvider = getChatProvider(chat.id)
  const phoneModel = shutIn && (!p.model || isAppleModel(p.model)) ? undefined : p.model
  const askedModel =
    phoneModel !== undefined && modelBelongsTo(phoneModel, sessionProvider) ? phoneModel : undefined
  const askedMode =
    !shutIn && modeBelongsTo(p.permissionMode, sessionProvider) ? p.permissionMode : undefined
  if (session && !session.owned && (askedModel !== undefined || askedMode !== undefined)) {
    const cur = getSessionOpts(session.id)
    const wantModel = askedModel ?? cur?.model ?? ''
    const wantMode = askedMode ?? cur?.permissionMode ?? 'bypassPermissions'
    if (
      (cur?.model ?? '') !== wantModel ||
      (cur?.permissionMode ?? 'bypassPermissions') !== wantMode
    ) {
      stopAgent(
        session.id,
        `phone message asks for another model or mode: model ${cur?.model ?? ''} -> ${wantModel}, mode ${cur?.permissionMode ?? ''} -> ${wantMode}`
      )
      session = undefined
    }
  }
  if (!session) {
    const ws = getWorkspace(chat.workspaceId)
    if (!ws) return fail('not-found', 'no such project')
    const provider = getChatProvider(chat.id)
    const opts: AgentStartOptions = {
      cwd: chat.cwd ?? ws.path,
      workspaceId: ws.id,
      chatId: chat.id,
      resumeSessionId: getChat(chat.id)?.claudeSessionId ?? chat.claudeSessionId,
      browserProject: ws.kind === 'browser',
      // The chat's own agent — a phone message must not hand a Codex thread id
      // to `claude --resume` (or the other way round). A chat that has never run
      // takes the app's current default, so the picker on the Mac still decides.
      provider,
      // Models are backend-specific; the four product permission modes are
      // shared and Codex translates them to sandbox + approval policy.
      permissionMode: modeBelongsTo(p.permissionMode, provider)
        ? (p.permissionMode ?? permissionModeSetting())
        : permissionModeSetting(),
      // Explicit choice on the message, else the conversation's own model, else
      // the app default — the same order the Mac's picker resolves in, so a chat
      // pinned to a model runs on it no matter which device pressed send.
      model: startModel(
        provider,
        phoneModel,
        getChatModel(chat.id) ?? undefined,
        kvGet('cove.model') || undefined
      )
    }
    const id = startAgent(null, opts)
    session = { id, chatId: chat.id, workspaceId: ws.id, owned: false }
  }
  const sent = sendToAgent(session.id, p.text, p.images ?? [], {
    from: 'ios',
    localId: p.localId,
    replyTo: p.replyTo,
    // A tapped option (it arrives as plain text) or a quoted late pick is an answer: never folded.
    standalone: !!p.replyTo || pickOfOpenAsk(chat.id, p.text),
    glance: p.glance,
    ...(p.source ? { source: p.source } : {}),
    ...(p.via ? { via: p.via } : {}),
    ...(p.silent ? { silent: true } : {}),
    ...(p.nth !== undefined ? { nth: p.nth } : {}),
    ...(p.place !== undefined ? { place: p.place } : {})
  })
  // Only a message that actually reached the agent counts as seen — recording a
  // failed send would make the legitimate retry look like a duplicate and eat it.
  if (sent && p.localId) noteSent(chat.id, p.localId)
  return sent
    ? { ok: true, result: { sessionId: session.id } }
    : fail('unavailable', 'agent not accepting input')
}

// A loop round for a chat no window has open starts its agent the way a
// phone message does.
setUnattendedSend(async (chatId, text) => (await sendToChat({ chatId, text, place: placeNow() })).ok)
/**
 * A limit in a chat no window has open: the same message, sent again on the account or
 * agent main moved the chat to (see carryOnWithoutWindow in agent.ts). Called at startup,
 * not at load: in the bundle this module loads before agent.ts has made its hook, and a
 * call from here at load stopped the app from starting at all.
 */
export function registerResendWithoutWindow(): void {
  setResendWithoutWindow(
    async (chatId, text, images, source, silent, place) =>
      (
        await sendToChat({
          chatId,
          text,
          ...(images.length ? { images } : {}),
          ...(source ? { source } : {}),
          ...(silent ? { silent: true } : {}),
          ...(place !== undefined ? { place } : {})
        })
      ).ok
  )
}

/** The dot's request: sent the way a phone sends one, into a chat nobody has open. */
/**
 * Delete a conversation the way the window does: its agent stopped, and its
 * copy of the project taken with it. Deleting only the row left the worktree
 * and its branch on disk, so the Mac kept showing a row for a conversation
 * that was gone. The copy stays while another chat works in it; `stays` says so.
 */
export async function deleteChatFully(
  chatId: string,
  why: string,
  /** `folderStays`: the person was told so before their yes. Only the conversation goes. */
  opts: { folderStays?: boolean } = {}
): Promise<{ deleted: boolean; stays?: string }> {
  const dying = getChat(chatId)
  if (!dying) return { deleted: false }
  const s = findSessionByChat(chatId)
  if (s) stopAgent(s.id, why, { final: true })
  const copy =
    !dying.cwd || !inWorktree(dying.cwd)
      ? undefined
      : opts.folderStays
        ? { stays: (await copyStaysNow(dying.cwd, [chatId])) ?? FOLDER_STAYED }
        : await removeAndSay(worktreeProject(dying.cwd), dying.cwd, [chatId])
  deleteChat(chatId)
  broadcastToWindows('projects:changed', {})
  pushChats()
  return { deleted: true, ...(copy?.stays ? { stays: copy.stays } : {}) }
}

export async function askFromDot(
  chatId: string,
  text: string,
  images: { mediaType: string; data: string }[] = [],
  source?: 'superagent',
  via?: 'conductor' | 'agent',
  mayGo?: () => boolean
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Every send of the Conductor's is its own words, never the person asking for their browser
  // (browser-ask.ts): the brief that merely says "my browser" used to count and sent agents to Brave.
  noteConductorSend(chatId, text)
  const r = await sendToChat({ chatId, text, images, glance: images.length > 0, source, ...(via ? { via } : {}), ...(mayGo ? { mayGo } : {}),
    // "Go on": decided on now, and not sent when a stop comes while its folder is brought up to date.
    ...(source && isNudge(text) ? { place: placeNow() } : {})
  })
  return r.ok ? { ok: true } : { ok: false, error: r.error.message }
}

/**
 * A message the person typed on an agent's card in the Conductor (text and pictures they picked):
 * the same send as the phone's, so it goes to the running agent and waits for its turn. Never a
 * `glance` (that marks the dot's screen look) and never a notice: it is the person's own words.
 */
export async function sendFromCard(
  chatId: string,
  text: string,
  images: { mediaType: string; data: string }[] = [],
  via?: 'conductor' | 'agent'
): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await sendToChat({ chatId, text, ...(images.length ? { images } : {}), ...(via ? { via } : {}) })
  return r.ok ? { ok: true } : { ok: false, error: r.error.message }
}

/**
 * Stop in a chat with no running agent: "Until done" may be about to send it on, and nothing else
 * would hear the Stop. True when the mode was on.
 */
function stoppedIdle(chatId: string): boolean {
  const heard = { on: false }
  agentBus.emit('stopped-idle', { chatId, heard })
  // Always: the watchdog may be about to send on an agent whose process ended with its failed turn.
  plainStopAt.set(chatId, Date.now())
  if (heard.on) stoppedAt.set(chatId, Date.now())
  return heard.on
}

/** The dot's Stop: the same interrupt the phone's is. */
export async function stopFromDot(chatId: string): Promise<boolean> {
  const s = findSessionByChat(chatId)
  if (!s) {
    phoneQueue.keep(chatId)
    const on = stoppedIdle(chatId)
    return takeBackSends(chatId) || on
  }
  interruptedChats.add(chatId)
  stoppedAt.set(chatId, Date.now())
  await hardInterruptAgent(s.id, { why: 'dot' })
  return true
}

/** A chat whose current turn ended via a deliberate stop, not a finish — see `chat.interrupt`. */
const interruptedChats = new Set<string>()
/** When each chat was last stopped on purpose: Conductor never sends a stopped session on. */
const stoppedAt = new Map<string, number>()
// The window's Stop (and any other deliberate interrupt) counts too, not only the phone's and the
// dot's. Registered after start-up: agent.ts and this module import each other, so agentBus does
// not exist yet while this file first runs.
setImmediate(() =>
  // `?.`: a unit test can load this file without agent.ts having finished (agent-images.test).
  agentBus?.on('interrupted', ({ chatId, takingOver, typed }: { chatId?: string; takingOver?: boolean; typed?: boolean }) => {
    if (chatId && typed) {
      interruptedChats.add(chatId)
      phoneQueue.keepPastAnswer(chatId)
    }
    if (chatId) stoppedAt.set(chatId, Date.now())
    if (chatId && !takingOver) plainStopAt.set(chatId, Date.now())
  })
)
/** …without the cuts that go on with a new message, which are no Stop for "Until done". */
const plainStopAt = new Map<string, number>()
/** When the person last stopped it, takeovers left out (0: not in this run). */
export function stoppedAtOf(chatId: string): number {
  return plainStopAt.get(chatId) ?? 0
}
export function stoppedRecently(chatId: string, withinMs = 60_000): boolean {
  return Date.now() - (stoppedAt.get(chatId) ?? 0) < withinMs
}

// Send whatever a phone queued for this chat once its turn actually ends. Runs
// off the same generating→false signal the desktop's own sidebar spinner uses
// (see log.ts), so it fires whether or not any window or phone is connected —
// that independence from both is the entire point of storing this on the Mac
// instead of in the phone's own memory.
//
// When exactly, and when a row is deleted: phone-queue.ts. The deps are set here and not in
// agent.ts, which this module and it import each other.
/** The place of each queued message when it was written (stop-place.ts); none after a restart, like the stops. */
const queuedAt = new Map<string, number>()
phoneQueue.setPhoneQueueDeps({
  rows: listQueuedSends,
  remove: (chatId, id) => {
    queuedAt.delete(id)
    cancelQueuedSend(chatId, id)
  },
  generating: isGenerating,
  settling: (chatId) => (isBeingDeleted(chatId) ? deleteSettled(chatId) : null),
  send: async (chatId, row) => {
    // Shown before, and its agent was stopped before it had it: again, without a second bubble.
    const again = inLog(chatId, row.id)
    // Sent now, but written when it was queued: it does not end a stop that came after that. A Stop now keeps it.
    const r = await sendToChat({ chatId, text: row.text, nth: queuedAt.get(row.id) ?? 0, place: placeNow(), ...(again ? { silent: true } : { localId: row.id }) })
    return r.ok && ((r.result as { sessionId?: string } | undefined)?.sessionId ?? null)
  },
  live: (id) => listSessions().some((s) => s.id === id),
  folding: isFolding
})
/** Chats with a turn running, as `busy` last said. */
const turns = new Set<string>()
logBus.on('busy', ({ chatId }: { chatId?: string; workspaceId?: string }) => {
  if (!chatId) return
  if (isGenerating(chatId)) {
    // A Stop pressed while nothing ran says nothing about the turn that starts now.
    if (!turns.has(chatId)) interruptedChats.delete(chatId)
    turns.add(chatId)
    return phoneQueue.turnStarted(chatId)
  }
  // `busy` also reports background tasks, and an exit a second time (reaper.ts): only a turn that
  // was running can end. The second one sent the queue right after a Stop.
  if (!turns.delete(chatId)) return
  if (interruptedChats.delete(chatId)) return phoneQueue.keep(chatId) // stopped, not finished: left for next time
  phoneQueue.idle(chatId)
})
setImmediate(() => {
  agentBus?.on('event', ({ id }: { id: string }) => phoneQueue.heard(id))
  agentBus?.on('interrupted', ({ chatId }: { chatId?: string }) => chatId && phoneQueue.interrupted(chatId))
  agentBus?.on('turn-cancelled', ({ id }: { id: string }) => phoneQueue.ended(id, 'cut'))
  agentBus?.on('exit', ({ id, deliberate }: { id: string; deliberate?: boolean }) =>
    phoneQueue.ended(id, deliberate ? 'cut' : 'died')
  )
})

function permissionModeSetting(): AgentStartOptions['permissionMode'] {
  const v = kvGet('cove.permissionMode')
  return v === 'acceptEdits' || v === 'plan' || v === 'bypassPermissions' || v === 'ask'
    ? v
    : 'bypassPermissions'
}

/** Internals the companion tests reach for; not part of the RPC surface. */
export const __testing = {
  finishedUploads,
  readForPhone,
  readChunk,
  takeUploadChunk
}

/**
 * The phone answered an agent's "sign-in expired" ask with Sign in: open the app's sign-in for that
 * account on the Mac and bring it forward. True when it was that, whatever the sign-in's outcome.
 */
async function phoneSignIn(chatId: string, text: string): Promise<boolean> {
  const { authWaitOf } = await import('../auth-waits')
  const { isSignInAnswer } = await import('../../shared/auth-expired')
  const w = authWaitOf(chatId)
  if (!w || !isSignInAnswer(text)) return false
  const { signInAccount } = await import('../accounts')
  const { BrowserWindow } = await import('electron')
  const { isDotWindow } = await import('../dot')
  const win =
    BrowserWindow.getAllWindows().find(
      (b) => !b.isDestroyed() && !isDotWindow(b) && b.isVisible()
    ) ?? null
  void signInAccount(w.accountId, win).catch(() => undefined)
  return true
}
