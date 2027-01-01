import { app, clipboard, ipcMain, shell } from 'electron'
import { createHash, randomUUID } from 'crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { basename, delimiter, isAbsolute, join } from 'path'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { changedSince, filesNamed } from './asked-files'
import { askSecure, dropGrants, dropSecureAsks, openOn, QUESTION_MS } from './secure-ask'
import { userShellPath } from './claude-cli'
import { hiddenForms, hideForms, secretParts } from './key-hide'
import { lookAt, PlaceTaken, writeKeyFile, writeKeyVariable, type Place } from './key-files'
import { commandHash, findProgram, runWithKeys, sweepKeyRuns } from './key-run'
import {
  endHour,
  endHoursOf,
  endHoursOfKey,
  giveHour,
  hourLeft,
  hoursOfKey,
  onHoursChanged
} from './key-hour'
import { replaceable } from './key-place'
import { sameStamp, stampOf, standingFor, wideHash, type Stamp } from './key-always'
import { readYaml, wordsHere } from './key-programs'
import { KeyVault } from './key-vault'
import { OwnKeyVault } from './own-key-vault'
import { hookBus, requestKeyUseApproval, resolveKeyHour, TOOL_WAIT_MS } from './hooks'
import { isWatchTurn } from './watch-turn'
import { isKnownIncognito } from './incognito-ids'
import { agentPidsFor, audit, cipher, keyGens, setKeyScrub, trusted } from './logins'
import { callerAllowed, npmCodexChild } from './peer-pid'
import { joinPath } from './platform-shell'
import { chatCwd, getChat, getWorkspaceName, getWorkspacePath } from './store'
import { onDeskGone } from './terminal-gone'
import { broadcastToWindows } from './util'
import { guardArgs } from '../shared/key-guard'
import {
  ASKS_PER_CHAT,
  agentSays,
  alwaysNote,
  cleanKeyName,
  cleanReason,
  commandLine,
  ENV_NAME,
  envLine,
  envRefused,
  HOUR_NOTE,
  KEYS_PER_ASK,
  refusedCommand,
  runsScript,
  templateProblem,
  tidyValue,
  useNote,
  shortUse,
  usePreview,
  valueProblem,
  visible,
  type KeyAnswer,
  type KeyAnswerResult,
  type KeyAsk,
  type KeyAskItem,
  type KeyAskView,
  type KeyCheck,
  type KeyItemView,
  type KeyMeta,
  type KeyUse
} from '../shared/keys'
import { watchSecretWhy } from '../shared/watch-message'

/**
 * Keys an agent needs and never sees. ask_for_key puts a box in the chat; the person pastes there;
 * the agent hears "saved" or "declined". A kept key is used by name with run_with_key, which asks the
 * person and runs one command with it. Rules and words: shared/keys.ts.
 *
 * A value is in this process from the moment the person presses Save. It goes to the sealed vault or
 * to the file named on the card, and to a command they said yes to. It is never logged, never part
 * of an event, a notice or an error, and never sent to a window or a phone.
 */

export const KEY_TOOL_NAMES = ['ask_for_key', 'keys_list', 'run_with_key'] as const

let theVault: KeyVault | null = null
function vault(): KeyVault {
  return (theVault ??= new KeyVault(
    join(app.getPath('userData'), 'keys.vault'),
    cipher,
    Date.now,
    keyGens()
  ))
}

let theOwn: OwnKeyVault | null = null
function ownVault(): OwnKeyVault {
  return (theOwn ??= new OwnKeyVault(join(app.getPath('userData'), 'own-keys.vault'), cipher))
}

/** Keys written to files since the app started: hidden from tool answers too, never kept. */
let fileForms: string[] = []

const changed = (): void => broadcastToWindows('keys:changed', null)

/**
 * The keys Superagent uses itself (apple-key.ts), in a file of their own: no tool below reaches it.
 * null while the Keychain key is not there.
 */
export function ownKeys(): Pick<
  OwnKeyVault,
  'ownFor' | 'ownList' | 'putOwn' | 'shareOwn' | 'dropOwnFor'
> | null {
  return ownVault().ready() ? ownVault() : null
}
export const ownKeysChanged = changed
let ownGone: (workspaceIds: string[]) => void = () => undefined
/** Told when one is deleted in Settings. */
export function onOwnKeyDeleted(fn: (workspaceIds: string[]) => void): void {
  ownGone = fn
}

/** The own ones as Settings lists them, without a value. */
const ownMeta = (): KeyMeta[] =>
  ownVault()
    .ownList()
    .map((k) => ({
      id: k.id,
      name: `App Store Connect ${k.keyId}`,
      workspaceId: k.workspaceIds[0],
      shape: 'PEM key',
      createdAt: k.createdAt,
      updatedAt: k.createdAt,
      useCount: 0,
      own: k.workspaceIds
    }))

// --- The box ----------------------------------------------------------------

type Outcome = { saved: string[]; declined: string[] }
/** Tool calls still waiting for their box; a box without one tells its agent by message. */
const waiting = new Map<string, (o: Outcome) => void>()
const answering = new Set<string>()

/** A message from Superagent into a chat (index.ts hands in the phone's own way of sending). */
let tellAgent: (chatId: string, text: string) => Promise<unknown> = async () => undefined
export function setKeyMessenger(fn: (chatId: string, text: string) => Promise<unknown>): void {
  tellAgent = fn
}

const cwdOf = (a: { chatId: string; workspaceId: string }): string =>
  chatCwd(a.chatId) ?? getWorkspacePath(a.workspaceId) ?? app.getPath('home')

const CHECK_TEXT: Record<KeyCheck, (i: KeyAskItem, p?: Place) => string> = {
  'replace-key': (i) => `Replace the key “${i.name}” that is already kept`,
  'replace-file': () => 'Replace the file that is already there',
  'replace-variable': (i) =>
    `Replace the ${i.dest.kind === 'file' ? i.dest.variable : ''} that is already in this file`,
  'git-tracked': () => 'Save it anyway: git tracks this file, so the key can end up in a commit'
}

async function itemView(ask: KeyAsk, i: KeyAskItem): Promise<KeyItemView> {
  if (i.dest.kind === 'kept') {
    const there = !!vault().find(ask.workspaceId, i.name)
    return {
      id: i.id,
      name: i.name,
      kind: 'kept',
      checks: there ? [{ code: 'replace-key', text: CHECK_TEXT['replace-key'](i) }] : [],
      notes: []
    }
  }
  const { path, variable } = i.dest
  const base = {
    id: i.id,
    name: i.name,
    kind: variable ? ('variable' as const) : ('file' as const),
    ...(variable ? { variable } : {})
  }
  try {
    const p = await lookAt(path, variable, {
      cwd: cwdOf(ask),
      forbidden: [app.getPath('userData')]
    })
    const notes: string[] = []
    if (p.outside) notes.push('Outside the project folder.')
    if (p.gitUnknown) notes.push('Superagent could not check whether git tracks this file.')
    if (p.notIgnored) notes.push('Git does not ignore this file, so it could be committed later.')
    return {
      ...base,
      path: visible(p.path),
      checks: p.checks.map((code) => ({ code, text: CHECK_TEXT[code](i, p) })),
      notes,
      ...(p.blocked ? { blocked: p.blocked } : {})
    }
  } catch {
    return {
      ...base,
      path: visible(path),
      checks: [],
      notes: [],
      blocked: 'That place cannot be read.'
    }
  }
}

async function viewOf(ask: KeyAsk): Promise<KeyAskView> {
  return {
    id: ask.id,
    chatId: ask.chatId,
    workspaceId: ask.workspaceId,
    chatTitle: getChat(ask.chatId)?.title ?? '',
    project: getWorkspaceName(ask.workspaceId) ?? '',
    reason: ask.reason,
    items: await Promise.all(ask.items.map((i) => itemView(ask, i)))
  }
}

const cardOf = (a: KeyAsk): Record<string, unknown> => ({
  requestId: a.id,
  workspaceId: a.workspaceId,
  sessionId: a.chatId,
  toolName: 'mcp__cove-browser__ask_for_key',
  preview: `Paste a key: ${a.items.map((i) => i.name).join(', ')}`,
  kind: 'key'
})

function announce(a: KeyAsk, again = false): void {
  broadcastToWindows('guardrail:ask', cardOf(a))
  hookBus.emit('approval', {
    ...cardOf(a),
    macOnly: true,
    again,
    expiresAt: Date.now() + 86_400_000
  })
}

function close(a: KeyAsk, outcome: Outcome | null): void {
  broadcastToWindows('guardrail:resolved', {
    requestId: a.id,
    // Taken away with its chat: nobody answered.
    ...(outcome ? { outcome: outcome.saved.length ? 'approved' : 'denied', by: 'desktop' } : {})
  })
  hookBus.emit('approval-end', {
    requestId: a.id,
    outcome: outcome?.saved.length ? 'approved' : 'denied',
    by: 'desktop'
  })
  const w = waiting.get(a.id)
  waiting.delete(a.id)
  if (!outcome) return
  if (w) w(outcome)
  else
    void tellAgent(
      a.chatId,
      `[Superagent] The key box was answered. ${outcomeText(a, outcome)}`
    ).catch(() => undefined)
}

function outcomeText(a: Pick<KeyAsk, 'items'>, o: Outcome, all = a.items): string {
  const lines: string[] = []
  const kept = o.saved.filter((n) => all.find((i) => i.name === n)?.dest.kind !== 'file')
  const files = o.saved.filter((n) => !kept.includes(n))
  if (kept.length) lines.push(`Saved: ${kept.join(', ')}. Use it by name with run_with_key.`)
  if (files.length)
    lines.push(
      `Saved to the file you named: ${files.join(', ')}. Do not open, print or search that file: the key is in it. Let the program that needs it read it.`
    )
  if (o.declined.length)
    lines.push(
      `Declined: ${o.declined.join(', ')}. Do not ask for it again unless the person brings it up.`
    )
  return lines.join(' ')
}

const askById = (id: unknown): KeyAsk | undefined =>
  vault()
    .asks()
    .find((a) => a.id === id)

/** The person pressed Save. Everything about each place is looked at again now, not as it was drawn. */
export async function answerKeyAsk(id: string, raw: KeyAnswer): Promise<KeyAnswerResult> {
  const ask = askById(id)
  if (!ask) return { ok: false, error: 'This request is no longer open.' }
  if (answering.has(id)) return { ok: false, error: 'It is being saved.' }
  answering.add(id)
  try {
    const texts = new Map(
      (raw.values ?? [])
        .filter((v) => typeof v?.text === 'string' && v.text.trim())
        .map((v) => [v.id, v.text])
    )
    const given = ask.items.filter((i) => texts.has(i.id))
    if (!given.length) return { ok: false, error: 'Paste a key first.' }
    const view = await viewOf(ask)
    const errors: Record<string, string> = {}
    const ok = (i: KeyAskItem, c: KeyCheck): boolean =>
      (raw.confirmed ?? []).some((x) => x.id === i.id && x.code === c)
    for (const i of given) {
      const v = view.items.find((x) => x.id === i.id)!
      const text = texts.get(i.id)!
      const problem = valueProblem(text)
      if (problem) errors[i.id] = `${problem}.`
      else if (v.blocked) errors[i.id] = v.blocked
      else if (v.checks.some((c) => !ok(i, c.code))) errors[i.id] = 'Tick the box above to go on.'
      else if (
        i.dest.kind === 'file' &&
        i.dest.variable &&
        !envLine(i.dest.variable, tidyValue(text))
      )
        errors[i.id] = 'This file cannot hold a key with both kinds of quotes in it.'
    }
    if (Object.keys(errors).length) return { ok: false, errors, view }
    const saved: string[] = [...(ask.saved ?? [])]
    const left: KeyAskItem[] = []
    const values: string[] = []
    for (const i of given) {
      const value = tidyValue(texts.get(i.id)!)
      try {
        if (i.dest.kind === 'kept') {
          vault().put(ask.workspaceId, i.name, value)
          // A yes nobody has used yet was for the key before this one.
          const { id } = vault().find(ask.workspaceId, i.name)!
          dropGrants(id)
          endHoursOfKey(id)
          audit(
            ask.chatId,
            `🔑 You saved the key “${i.name}”. Superagent keeps it encrypted, and agents use it only in commands you allow`
          )
        } else {
          // The place as it is now, not the words the agent used: what was on the card is what is written.
          const p = await lookAt(i.dest.path, i.dest.variable, {
            cwd: cwdOf(ask),
            forbidden: [app.getPath('userData')]
          })
          const shown = view.items.find((x) => x.id === i.id)!
          if (p.blocked || visible(p.path) !== shown.path || p.checks.some((c) => !ok(i, c)))
            throw new PlaceTaken()
          if (i.dest.variable) writeKeyVariable(p.path, i.dest.variable, value)
          else
            writeKeyFile(
              p.path,
              value.endsWith('\n') || !value.includes('\n') ? value : value + '\n',
              {
                replace: ok(i, 'replace-file')
              }
            )
          fileForms = [...new Set([...fileForms, ...hiddenForms(secretParts(value))])].sort(
            (a, b) => b.length - a.length
          )
          audit(
            ask.chatId,
            `🔑 You saved the key “${i.name}” to ${shown.path}. Agents on this Mac can read that file`
          )
        }
        saved.push(i.name)
        values.push(value)
      } catch (e) {
        // Never the error's own words: they could carry the text.
        const code = (e as NodeJS.ErrnoException)?.code
        errors[i.id] =
          e instanceof PlaceTaken
            ? 'Something changed at that place meanwhile. Look at it again.'
            : code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
              ? 'This account may not write there.'
              : 'It could not be saved.'
        left.push(i)
      }
    }
    if (values.length) {
      clearPasted(values)
      await toTrash(raw.trash ?? [], values)
      changed()
    }
    if (left.length) {
      const items = ask.items.filter(
        (i) => !values.length || !given.includes(i) || left.includes(i)
      )
      vault().setAsk(id, items, saved)
      return { ok: false, errors, view: await viewOf({ ...ask, items }) }
    }
    vault().setAsk(id, [])
    close(ask, { saved, declined: ask.items.filter((i) => !given.includes(i)).map((i) => i.name) })
    return { ok: true }
  } finally {
    answering.delete(id)
  }
}

export function cancelKeyAsk(id: string): boolean {
  const ask = askById(id)
  if (!ask || answering.has(id)) return false
  vault().setAsk(id, [])
  close(ask, { saved: ask.saved ?? [], declined: ask.items.map((i) => i.name) })
  return true
}

/** The key is still on the clipboard, where any program can read it: taken off, if it is still that. */
function clearPasted(values: string[]): void {
  try {
    const t = clipboard.readText().trim()
    if (t && values.some((v) => v.trim() === t)) clipboard.clear()
  } catch {
    // no clipboard
  }
}

/** The file it was chosen from, when the person asked and it still holds exactly this key. */
export async function toTrash(paths: string[], values: string[]): Promise<void> {
  for (const p of paths.slice(0, KEYS_PER_ASK)) {
    try {
      if (typeof p !== 'string' || !isAbsolute(p) || statSync(p).size > 1024 * 1024) continue
      if (values.includes(tidyValue(readFileSync(p, 'utf8')))) await shell.trashItem(p)
    } catch {
      // still where it was; the card said it stays readable there
    }
  }
}

// --- The agent's tools ------------------------------------------------------

/** How long the call waits for its card (which stays longer, secure-ask.ts): what is left of the five minutes is the command's. */
const USE_WAIT_MS = 150_000

/** A Codex session's own processes (agent.ts, handed in by index.ts). */
let codexPids: (chatId: string) => number[] = () => []
export function setCodexPidsProbe(fn: (chatId: string) => number[]): void {
  codexPids = fn
}

export function registerKeyTools(
  server: McpServer,
  ctx: { workspaceId: string; chatId: string; callerPid: () => Promise<number | null> }
): void {
  const text = (t: string): { content: { type: 'text'; text: string }[] } => ({
    content: [{ type: 'text', text: t }]
  })
  /**
   * Only this chat's own agent process, for every key tool: the address of this server can be read by
   * any agent's shell, which could otherwise open a box in another chat, under that agent's name.
   */
  const mine = async (): Promise<boolean> => {
    const pid = await ctx.callerPid()
    return callerAllowed(pid, agentPidsFor(ctx.chatId)) || npmCodexChild(pid, codexPids(ctx.chatId))
  }
  const notMine =
    "Not done: keys answer only this chat's own agent through its tools, not a shell command or another conversation."
  const notReady = 'Keys are not available yet (the Keychain key is not ready).'

  server.registerTool(
    'ask_for_key',
    {
      description:
        'Ask the person for an API key, token, password for a program, kubeconfig, .pem or any other secret: a box opens in this chat, they paste it or drop the file there, and you only hear "saved" or "declined", never the key. Use it whenever you would otherwise tell them to create a file for a key, paste one somewhere, export one in a terminal or send one in the chat. They need not know whether they hold a token or a whole file: the box takes either. Leave save_to out: Superagent then keeps the key encrypted and you use it by name with run_with_key without ever being able to read it. Give save_to only when a program must read the key from a file by itself (a dev server and its .env); any agent can read such a file, and the box tells the person so.',
      inputSchema: {
        reason: z.string().min(1).max(600).describe('One short sentence: what the key is for'),
        keys: z
          .array(
            z.object({
              name: z
                .string()
                .describe(
                  'A short name the person recognises and you use later, e.g. "ingenia-prod" or "Stripe test key"'
                ),
              save_to: z
                .string()
                .max(1000)
                .optional()
                .describe(
                  'Only if a program must read it from a file: the path (absolute, ~/… or relative to your folder)'
                ),
              variable: z
                .string()
                .optional()
                .describe(
                  'With save_to: write NAME=key into that .env file, this being NAME, instead of making the key the whole file'
                )
            })
          )
          .min(1)
          .max(KEYS_PER_ASK)
      }
    },
    async ({ reason, keys }, extra) => {
      if (!(await mine())) return text(notMine)
      if (!vault().ready()) return text(notReady)
      const items: KeyAskItem[] = []
      for (const k of keys) {
        const name = cleanKeyName(k.name)
        if (!name)
          return text(
            'Not asked: a name is letters, digits, spaces and . _ ( ) - only, 60 at most.'
          )
        if (items.some((i) => i.name.toLowerCase() === name.toLowerCase()))
          return text(`Not asked: “${name}” is there twice.`)
        if (k.variable !== undefined && (!k.save_to || !ENV_NAME.test(k.variable)))
          return text('Not asked: variable needs save_to, and is a name like STRIPE_KEY.')
        const path = k.save_to?.trim()
        if (path !== undefined && (!path || visible(path) !== path))
          return text('Not asked: that path has characters a path on a card cannot have.')
        items.push({
          id: randomUUID(),
          name,
          dest: path
            ? { kind: 'file', path, ...(k.variable ? { variable: k.variable } : {}) }
            : { kind: 'kept' }
        })
      }
      const same = (a: KeyAskItem[]): string => JSON.stringify(a.map((i) => [i.name, i.dest]))
      const boxes = vault()
        .asks()
        .filter((a) => a.chatId === ctx.chatId)
      let ask = boxes.find((a) => same(a.items) === same(items))
      if (!ask) {
        if (boxes.length >= ASKS_PER_CHAT)
          return text('Not asked: this chat already has several key boxes open. Wait for those.')
        ask = {
          id: `key-${randomUUID()}`,
          chatId: ctx.chatId,
          workspaceId: ctx.workspaceId,
          reason: cleanReason(reason),
          items,
          createdAt: Date.now()
        }
        const v = await viewOf(ask)
        const no = v.items.find((i) => i.blocked)
        if (no) return text(`Not asked: “${no.name}” cannot be saved to ${no.path}. ${no.blocked}`)
        vault().addAsk(ask)
        announce(ask)
      }
      const open = ask
      const o = await new Promise<Outcome | null>((done) => {
        const end = (r: Outcome | null): void => {
          clearTimeout(timer)
          if (waiting.get(open.id) === answered) waiting.delete(open.id)
          done(r)
        }
        const answered = (r: Outcome): void => end(r)
        const timer = setTimeout(() => end(null), TOOL_WAIT_MS)
        // A second call for the same box takes over the waiting.
        waiting.set(open.id, answered)
        extra.signal.addEventListener('abort', () => end(null), { once: true })
      })
      return text(
        o
          ? outcomeText(open, o)
          : 'The box is still open in this chat; nobody has answered it yet. Carry on with what does not need the key, or end your turn: Superagent sends you a message when it is answered. Do not ask again.'
      )
    }
  )

  server.registerTool(
    'keys_list',
    {
      description:
        'The keys Superagent keeps for this project, by name and kind (one line, kubeconfig, PEM key…). You never see a key: name one to run_with_key.',
      inputSchema: {}
    },
    async () => {
      if (!(await mine())) return text(notMine)
      if (!vault().ready()) return text(notReady)
      const kept = vault().list(ctx.workspaceId)
      return text(
        kept.length
          ? JSON.stringify(
              kept.map((k) => ({ key: k.name, kind: k.shape })),
              null,
              1
            )
          : 'No keys kept for this project. Ask for one with ask_for_key.'
      )
    }
  )

  server.registerTool(
    'run_with_key',
    {
      description:
        'Run a command that needs a kept key (keys_list, ask_for_key) without seeing the key. The person sees the exact command and says yes (once, or always for exactly that command: keep it the same from call to call, and leave a script that works alone); Superagent runs it without a shell (no pipes, no $VARIABLES) and gives you its output, where it tries to hide the key. The command gets an empty home and none of your environment, so no settings file (~/.curlrc, ~/.aws, ~/.ssh/config) is read and nothing it saves there stays: give everything as arguments. It runs in an empty folder: use full paths, or in_project for a command that needs the project folder. Several commands in one call are one question, so put a whole check together. ' +
        'give_as: "pipe" (best: the key is a path only this command can read; write {key} where the path goes, or name the variable that holds the path in env_name. kubectl: ["kubectl","--kubeconfig={key}","auth","can-i","--list"]); "stdin" (a program that reads it from its input); "file" (as pipe but a temporary file, for programs that cannot read a pipe: helm, ssh -i); "env" (the variable env_name holds the key; curl can use it: ["curl","--variable","%API_KEY","--expand-header","Authorization: Bearer {{API_KEY}}","https://…"], or with a pipe "--variable","API_KEY@{key}"; plain request switches only: no -L, no output or settings files). Prefer pipe or stdin. ' +
        'If the key is a bare token and the program wants a file around it (a kubeconfig, .npmrc), give that file as template with {{key}} where the token goes. Several keys: {key1}, {key2}.',
      inputSchema: {
        what_for: z
          .string()
          .min(1)
          .max(600)
          .describe(
            'One short plain sentence for the person, who may not know the command: what this does and why. Shown as your words, 160 characters at most'
          ),
        keys: z
          .array(
            z.object({
              key: z.string().describe('Its name'),
              give_as: z.enum(['pipe', 'stdin', 'file', 'env']).default('pipe'),
              env_name: z.string().optional(),
              template: z.string().max(20_000).optional()
            })
          )
          .min(1)
          .max(5),
        commands: z
          .array(z.array(z.string().max(4000)).min(1).max(100))
          .min(1)
          .max(8)
          .describe('Each command as a list: the program, then its arguments'),
        in_project: z
          .boolean()
          .optional()
          .describe(
            'Run in your folder instead of an empty one. The card then warns that project files can change what runs'
          ),
        timeout_seconds: z
          .number()
          .min(1)
          .max(120)
          .optional()
          .describe('For all of them together; 60 if left out')
      }
    },
    async ({ what_for, keys, commands, in_project, timeout_seconds }, extra) => {
      if (!(await mine())) return text(notMine)
      if (!vault().ready()) return text(notReady)
      const says = agentSays(what_for)
      if (!says) return text('Not run: say in what_for what this is for.')
      const uses: KeyUse[] = []
      const ids: string[] = []
      const saved: number[] = []
      for (const k of keys) {
        const rec = vault().find(ctx.workspaceId, k.key)
        if (!rec)
          return text(
            `Not run: no key “${visible(k.key)}” is kept for this project. Ask for it with ask_for_key.`
          )
        if (k.give_as === 'env' && !k.env_name)
          return text('Not run: give_as "env" needs env_name.')
        if (k.env_name && (!ENV_NAME.test(k.env_name) || envRefused(k.env_name)))
          return text(`Not run: ${visible(k.env_name)} cannot hold a key.`)
        if (k.template && !k.template.includes('{{key}}'))
          return text('Not run: the template needs {{key}} where the key goes.')
        if (k.template) {
          const kube =
            k.env_name === 'KUBECONFIG' || commands.some((c) => KUBE_TOOL.test(c[0] ?? ''))
          const no = templateProblem(k.template, kube, readYaml)
          if (no) return text(`Not run: ${no}.`)
        }
        ids.push(rec.id)
        saved.push(rec.updatedAt)
        uses.push({
          key: rec.name,
          as: k.give_as,
          ...(k.env_name ? { env: k.env_name } : {}),
          ...(k.template ? { template: k.template } : {})
        })
      }
      if (uses.filter((u) => u.as === 'stdin').length > 1)
        return text('Not run: only one key can go to the standard input.')
      const folder = cwdOf(ctx)
      const agentDirs = [
        folder,
        getWorkspacePath(ctx.workspaceId) ?? '',
        '/tmp',
        '/private/tmp',
        tmpdir()
      ].filter(Boolean)
      const path = joinPath([
        userShellPath() ?? '',
        process.env.PATH ?? '',
        '/opt/homebrew/bin',
        '/usr/local/bin'
      ])
      // What the command starts by itself is found here too: not in a folder agents write in all day.
      const childPath = path
        .split(delimiter)
        .filter((d) => isAbsolute(d) && !agentDirs.some((a) => d === a || d.startsWith(a + '/')))
        .join(delimiter)
      const found: { argv: string[]; path: string; here: string[] }[] = []
      for (const argv of commands) {
        const no = refusedCommand(argv)
        if (no) return text(`Not run: ${no}.`)
        const p = findProgram(argv[0], path, folder)
        if (!p) return text(`Not run: there is no program “${visible(argv[0])}” here.`)
        // The name it is called by can hide what it is (a link in the project named kubectl to a shell).
        const name = realName(p)
        const real = refusedCommand([name, ...argv.slice(1)])
        if (real) return text(`Not run: ${real}.`)
        const g = guardArgs(argv, name.toLowerCase())
        if ('no' in g) return text(`Not run: ${g.no}.`)
        found.push({ argv: g.argv, path: p, here: wordsHere(g.argv, p) })
      }
      const script = found.some(
        (c) =>
          runsScript(c.argv, c.path, agentDirs) ||
          runsScript([realName(c.path), ...c.argv.slice(1)], c.path, agentDirs)
      )
      // Project tools need their folder; for the rest an empty one, where no settings file waits.
      const cwd = script || in_project ? folder : null
      const files = found.some((c) =>
        c.here.slice(1).some((a) => agentDirs.some((d) => a.includes(d + '/')) || namesFile(a))
      )
      let hash: string, named: Map<string, string>
      try {
        named = filesNamed(found, cwd)
        hash = commandHash(found, uses, cwd)
      } catch (e) {
        return text(`Not run: ${(e as Error).message}. Name the one file the command needs.`)
      }
      const label = found
        .map((c) => commandLine([basename(c.path), ...c.argv.slice(1)]))
        .join(' ; ')
      const names = uses.map((u) => `“${u.key}”`).join(', ')
      const short = label.length > 160 ? label.slice(0, 159) + '…' : label
      const preview = usePreview(uses, found, cwd)
      // Taken now, as the card shows it: code that changes while it is up is not what "Always" is for.
      const standsFor = (): ReturnType<typeof standingFor> =>
        standingFor(
          hash,
          found,
          cwd,
          agentDirs,
          (n) => findProgram(n, path, folder),
          uses.map((use) => ({
            use,
            value: vault().find(ctx.workspaceId, use.key)?.value ?? ''
          }))
        )
      const standing = standsFor()
      const codeAsShown = (): boolean => {
        const now = standsFor()
        return 'no' in standing || (!('no' in now) && now.hash === standing.hash)
      }
      const loose = found.some((c) => replaceable(c.path))
      // The kind this card offers: pinned wherever that can be told, and never both.
      const wide = 'no' in standing
      const mark = wide ? wideHash(found, uses, cwd) : standing.hash
      const kind = wide ? 'wide' : standing.script ? 'script' : 'program'
      // Work an Apple Watch message started: a kept yes does not count, and this one is not kept.
      const watch = isWatchTurn(ctx.chatId)
      const secret = isKnownIncognito(ctx.chatId)
      const offered = !watch && !secret && vault().guarded()
      const card = {
        note: useNote(uses, script || !!cwd || files, loose),
        says,
        ...(offered
          ? { always: alwaysNote(kind) }
          : {
              noAlways: watch
                ? 'Always allow is off here: a message from your Apple Watch started this work, so each use asks.'
                : secret
                  ? 'Always allow is off in an incognito chat: it would keep this command after the chat.'
                  : 'Always allow is off: Superagent can’t reach the Keychain on this Mac, so it could not be kept safe.'
            }),
        ...(!watch && !secret ? { hour: HOUR_NOTE } : {}),
        short: shortUse(uses, found, cwd, {
          home: homedir(),
          project: getWorkspacePath(ctx.workspaceId) ?? '',
          code: script || !!cwd || files,
          loose,
          ...(!watch && !secret ? { hour: true } : {}),
          ...(offered ? { always: kind } : {})
        })
      }
      // The words of the command and nothing of its code, as a wide Always, but for this conversation.
      const hourOf = { chatId: ctx.chatId, keys: ids, mark: wideHash(found, uses, cwd) }
      // At the press, and only for the code its card was drawn for: what changes after that is the hour's to cover.
      const missed = (button: string): void =>
        audit(
          ctx.chatId,
          `🔑 The key ${names}: “${button}” did not count for ${short}: its program, code or files, or the key, changed while the card was open`
        )
      const once = (): boolean => {
        const still = same()
        if (!still) missed('Allow once')
        return still
      }
      const hour = (): boolean => {
        if (watch || isKnownIncognito(ctx.chatId)) return false
        if (!same()) {
          missed('Allow for 1 hour')
          return false
        }
        giveHour({
          ...hourOf,
          workspaceId: ctx.workspaceId,
          label: preview.split('\n').slice(1).join('\n')
        })
        audit(
          ctx.chatId,
          `🔑 The key ${names}: for one hour ${short} runs without asking in this conversation, also when its code or files change`
        )
        return true
      }
      // At the press too, also after the call had ended, and only for the code its card was drawn for. Kept or not,
      // everyone is told what happened.
      const always = (): 'always' | 'once' | 'changed' => {
        if (watch || isKnownIncognito(ctx.chatId)) return 'once'
        if (!same()) {
          missed('Always allow')
          return 'changed'
        }
        const what = createHash('sha256').update(preview).digest('hex')
        try {
          // Settings shows all of it, as the card did: two commands that differ at the end look different.
          vault().allow(ids, mark, what, preview.split('\n').slice(1).join('\n'), wide)
        } catch {
          // Not written: it was for this once.
        }
        changed()
        const kept = vault().isAllowed(ids, mark, wide)
        audit(
          ctx.chatId,
          kept
            ? `🔑 The key ${names}: from now on ${short} runs without asking${wide ? ', also when its code or files change' : ''}`
            : `🔑 The key ${names}: “Always allow” for ${short} could not be saved, so it asks again next time`
        )
        return kept ? 'always' : 'once'
      }
      // The keys the card was drawn for: one pasted over since is another key, under the same id.
      const sameKeys = (): boolean =>
        ids.every((id, i) => {
          const r = vault().find(ctx.workspaceId, uses[i].key)
          return r?.id === id && r.updatedAt === saved[i]
        })
      const same = (): boolean => {
        try {
          return commandHash(found, uses, cwd) === hash && codeAsShown() && sameKeys()
        } catch {
          return false // the program is gone
        }
      }
      // A wide yes still counts once the command can be pinned. A pinned one never stands in for a wide one.
      const widely = vault().isAllowed(ids, hourOf.mark, true)
      const stands = (): boolean =>
        !watch && !secret && (vault().isAllowed(ids, hourOf.mark, true) || (!wide && vault().isAllowed(ids, mark)))
      const before = stands()
      const inHour = !watch && !secret && !before && hourLeft(hourOf) > 0
      const said = before
        ? ('always' as const)
        : inHour
          ? ('hour' as const)
          : await askSecure(
            {
              chatId: ctx.chatId,
              workspaceId: ctx.workspaceId,
              // The card's own words too, but not what the agent says it is for: that is no part of what runs.
              // An unused yes from other work is not one for the Watch's either.
              // The code beside a script counts: changed while the card is up, it is another question.
              mark: `${watch ? 'watch ' : ''}key ${'no' in standing ? hash : standing.hash} ${ids.map((id, i) => `${id}@${saved[i]}`).join(',')} ${preview}`,
              refs: ids,
              open: (signal, life) =>
                requestKeyUseApproval(ctx.workspaceId, ctx.chatId, preview, card, signal, {
                  ...life,
                  ...(watch ? { why: watchSecretWhy('key') } : secret ? {} : { onHour: hour, onAlways: always }),
                  onOnce: once
                }),
              about: `the use of ${names} in ${short}`,
              thenCall: 'Call run_with_key again with exactly the same keys and commands.',
              signed: true,
              still: same,
              void: () => !sameKeys()
            },
            extra.signal,
            USE_WAIT_MS
          )
      const answer = (watch || secret) && (said === 'always' || said === 'hour') ? 'once' : said
      if (answer === 'cancelled') return text('Not run: the call was cancelled.')
      if (answer === 'full')
        return text('Not run: this chat already has several such questions open. Wait for those.')
      if (answer === 'waiting')
        return text(
          `Not run yet: nobody has answered. The question stays open ${openOn(ctx.chatId)}, ${Math.round(QUESTION_MS / 60_000)} minutes in all. Tell the person in one line what waits for their yes, then carry on with what does not need it, or end your turn: Superagent sends you a message when they answer. Do not ask again before that.`
        )
      if (answer === 'deny') {
        audit(ctx.chatId, `🔑 Did not use the key ${names}: you said no to ${short}`)
        return text(
          `Not run: the person said no. Do not ask again for this; carry on without it or ask them what to do.`
        )
      }
      const swapped =
        'Not run: the program changed while the question was open, or a file the command names or the key did. Call again.'
      if (answer === 'changed') return text(swapped)
      // Which files run, for a yes nobody is there to give: compared again after each command.
      const pinned = answer === 'always' && !widely && !('no' in standing) ? standing : null
      const stamp = (): Stamp | null => pinned && stampOf(found, cwd, pinned)
      const stamped = stamp()
      // What they said yes to is what runs: a program swapped while the card was open is another program.
      if (!same()) return text(swapped)
      if (extra.signal.aborted) return text('Not run: the call was cancelled.')
      // One that could not be kept came back as a yes for this once, and those run to their end.
      const byAlways = answer === 'always'
      const values = ids.map((id, i) => {
        const r = vault().find(ctx.workspaceId, uses[i].key)
        return r?.id === id ? r.value : null
      })
      if (values.some((v) => v === null)) return text('Not run: that key was just removed.')
      const hourly = answer === 'hour'
      const time = (timeout_seconds ?? 60) * 1000
      const until = Date.now() + (hourly ? Math.min(time, hourLeft(hourOf)) : time)
      const out: string[] = []
      for (const c of found) {
        const left = until - Date.now()
        out.push(`$ ${commandLine(c.argv)}`)
        if (left < 500 || extra.signal.aborted) {
          out.push('(not run: the time was up)')
          continue
        }
        // Over, or taken back in Settings, while the one before it ran.
        if (hourly && !hourLeft(hourOf)) {
          out.push('(not run: the hour the person allowed is over)')
          break
        }
        if (byAlways && !stands()) {
          out.push('(not run: the person took back “Always allow” for this, or the key was changed)')
          break
        }
        // A step before this one had time to run: what the person saw named is still what is there.
        const other = out.length > 1 ? changedSince(named) : null
        if (other) {
          out.push(`(not run: ${visible(other)} changed since the person said yes)`)
          break
        }
        const r = await runWithKeys({
          path: c.path,
          argv: c.argv,
          uses: uses.map((use, i) => ({ use, value: values[i]! })),
          cwd,
          envPath: childPath,
          timeoutMs: left,
          tempRoot: app.getPath('userData')
        })
        if (r.out.trim()) out.push(r.out.trimEnd())
        if (r.err.trim()) out.push(`[errors]\n${r.err.trimEnd()}`)
        out.push(r.stopped ? '(stopped: it took too long)' : `(ended with ${r.code ?? 'a signal'})`)
        if (pinned && !sameStamp(stamped, stamp())) {
          try {
            vault().drop(pinned.hash)
          } catch {
            // Not written: it asks until the app starts again, and then only if the files are the same.
          }
          audit(
            ctx.chatId,
            `🔑 The key ${names}: ${short} is no longer always allowed, because files it uses changed while it ran. The script may have written them itself; if not, something else changed them, and what ran had the key`
          )
          out.push(
            '(files it uses changed while it ran, so the person is asked again next time; the script may have written them itself. Commands after it were not run)'
          )
          break
        }
      }
      vault().used(ids)
      changed()
      audit(
        ctx.chatId,
        `🔑 Used the key ${names} in ${short} (${before ? 'you always allow it' : inHour ? 'you allowed it for an hour' : 'you allowed it'})`
      )
      return text(out.join('\n'))
    }
  )
}

/** Programs that read a kubeconfig: a template that cannot be checked never reaches them. */
const KUBE_TOOL =
  /(^|\/)(kubectl|oc|helm|helmfile|kustomize|k9s|stern|flux|argocd|skaffold|tilt|terraform|tofu)$/i

/** An argument that names a file which is there: what is in it is not on the card. */
function namesFile(arg: string): boolean {
  if (/(^|[=@<:,])\.\.\//.test(arg)) return true
  return [...arg.matchAll(/(?:^|[=@<:,])(\/[^,;]*)/g)].some(
    ([, p]) => !/^\/dev\/(null|fd\/)/.test(p) && existsSync(p)
  )
}

function realName(p: string): string {
  try {
    return basename(realpathSync(p))
  } catch {
    return basename(p)
  }
}

// --- Wiring -----------------------------------------------------------------

export function registerKeyIpc(): void {
  setKeyScrub((t) => {
    const f = [...(theVault?.hidden() ?? []), ...(theOwn?.hidden() ?? [])]
    const a = f.length ? hideForms(t, f) : t
    return fileForms.length ? hideForms(a, fileForms) : a
  })
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R): void =>
    ipcMain.handle(channel, (e, ...args) => {
      // The app's own window and nothing else: not a page in a pane, not the dot.
      if (!trusted(e)) throw new Error('not allowed')
      return fn(...(args as A))
    })
  handle('keys:pending', () => (vault().ready() ? openAsks().map(cardOf) : []))
  handle('keys:view', async (id: string) => {
    const a = askById(id)
    return a ? viewOf(a) : null
  })
  handle('keys:answer', (id: string, a: KeyAnswer) => answerKeyAsk(id, a))
  handle('keys:cancel', (id: string) => cancelKeyAsk(id))
  handle('keys:list', () =>
    vault().ready()
      ? [...ownMeta(), ...vault()
          .list()
          .map((k) => {
            const hours = hoursOfKey(k.id).map(({ chatId, ...h }) => ({
              ...h,
              chat: getChat(chatId)?.title ?? ''
            }))
            return hours.length ? { ...k, hours } : k
          })]
      : []
  )
  handle('keys:allow-hour', (requestId: string, shown: string) =>
    resolveKeyHour(String(requestId), String(shown))
  )
  handle('keys:end-hour', (hourId: string) => endHour(String(hourId)))
  onHoursChanged(changed)
  handle('keys:remove', (id: string) => {
    const projects = ownVault().removeOwn(id)
    if (projects.length) ownGone(projects)
    const ok = projects.length > 0 || vault().remove(id)
    dropGrants(id)
    endHoursOfKey(id)
    changed()
    return ok
  })
  handle('keys:disallow', (id: string, allowedId: string) => {
    dropGrants(id)
    const ok = vault().disallow(id, allowedId)
    changed()
    return ok
  })
  onDeskGone((chatId) => {
    dropSecureAsks(chatId)
    endHoursOf(chatId)
    for (const a of theVault
      ?.asks()
      .filter((x) => x.chatId === chatId || x.workspaceId === chatId) ?? []) {
      vault().setAsk(a.id, [])
      close(a, null)
    }
  })
  void app.whenReady().then(() => {
    sweepKeyRuns(app.getPath('userData'))
    vault().ready()
  })
}

/** Open requests whose chat is still there; the others go. */
function openAsks(): KeyAsk[] {
  const all = vault().asks()
  const live = all.filter((a) => getChat(a.chatId))
  for (const a of all) if (!live.includes(a)) vault().setAsk(a.id, [])
  return live
}

/** After a start: boxes left open are open again (what was typed in them is not: it was never kept). */
export function restoreKeyAsks(): void {
  // The scrub knows only what was opened, and nothing else may open this one before an agent's first tool answer.
  try {
    ownVault().ready()
  } catch {
    // The agents' keys are hidden all the same.
  }
  if (vault().ready()) for (const a of openAsks()) announce(a, true)
}
