/**
 * Auto in the Model menu, main's side (rules: shared/auto-model.ts). `chats.model` holds 'auto'; what
 * it picked is made once per chat and kept in kv, so a restart, another account and the phone all run
 * the same model. agent.ts puts the real model in at the start and before a message between turns.
 */
import { getChatModel, getDb, kvGet, kvSet, loadChatItems } from './store'
import { conductorOfMain } from './conductor-store'
import { cachedClaudeModels } from './claude/models'
import { broadcastToWindows } from './util'
import {
  AUTO_FROM_KEY,
  AUTO_PICK_KEY,
  autoAfterMessage,
  autoCanRun,
  autoPick,
  modelForLevel,
  isAutoModel,
  readAutoPick,
  type AutoPick,
  type ListedModel,
  type TaskText
} from '../shared/auto-model'

/** Until the CLI has said what it offers (the first seconds after launch): the names it always knows. */
const PLAIN: readonly ListedModel[] = [
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' }
]
const models = (): readonly ListedModel[] => cachedClaudeModels() ?? PLAIN

/** This chat is on Auto: its own pick, or the app default when it has none. */
export function onAuto(chatId: string): boolean {
  return isAutoModel(getChatModel(chatId) ?? kvGet('cove.model'))
}

export function autoPickOf(chatId: string): AutoPick | null {
  return readAutoPick(kvGet(AUTO_PICK_KEY + chatId))
}

function keep(chatId: string, pick: AutoPick): AutoPick {
  kvSet(AUTO_PICK_KEY + chatId, JSON.stringify(pick))
  broadcastToWindows('chat:auto-pick', { chatId, pick })
  return pick
}

/** What the chat ran before Auto, for one that keeps it: its own model, else the app default. */
function modelBefore(chatId: string): Pick<AutoPick, 'id' | 'label'> {
  const app = kvGet('cove.model') ?? ''
  const id = kvGet(AUTO_FROM_KEY + chatId) || (isAutoModel(app) ? '' : app)
  if (!id || id === 'default' || !autoCanRun(id)) return { id: '', label: 'Default' }
  return { id, label: models().find((m) => m.id === id)?.label ?? id }
}

/** Judge a task now (a new agent's brief) and keep the pick. */
export function pickForTask(chatId: string, task: TaskText): AutoPick {
  return keep(chatId, autoPick(task, models()))
}

type Msg = { kind?: string; msg?: { role?: string; text?: string; system?: boolean } }

/**
 * The pick for a chat on Auto that is about to run. A Conductor's Main and a chat already under way
 * keep the model they have (a switch would re-read the whole conversation); a new chat is judged on
 * its first message. Null: nothing written yet, so nothing to judge.
 */
export function resolveAuto(chatId: string, firstMessage?: string): AutoPick | null {
  const had = autoPickOf(chatId)
  if (had) {
    // The same model under today's name ("Sonnet" → "Sonnet 5.6"), or its family's if it is gone.
    const listed = cachedClaudeModels()
    const m =
      listed && had.level
        ? (listed.find((x) => x.id === had.id) ?? modelForLevel(had.level, listed))
        : null
    return m && (m.id !== had.id || m.label !== had.label)
      ? keep(chatId, { ...had, id: m.id, label: m.label })
      : had
  }
  if (conductorOfMain(getDb(), chatId))
    return keep(chatId, { ...modelBefore(chatId), level: null, why: 'the Conductor keeps its model' })
  const said = (loadChatItems(chatId) as Msg[]).filter(
    (it) => it.kind === 'msg' && !it.msg?.system && it.msg?.text?.trim()
  )
  // What it ran before is another agent's model: nothing of Claude's to keep, so the task is judged.
  const foreign = !autoCanRun(kvGet(AUTO_FROM_KEY + chatId) ?? '')
  if (!foreign && said.some((it) => it.msg?.role === 'assistant'))
    return keep(chatId, { ...modelBefore(chatId), level: null, why: 'kept, this chat was under way' })
  const text = said.find((it) => it.msg?.role === 'user')?.msg?.text ?? firstMessage
  return text?.trim() ? pickForTask(chatId, { text }) : null
}

/** One line in the chat when it moves up. */
export const movedUpLine = (p: AutoPick): string =>
  `↑ Auto: ${p.label} from here (${p.why.replace(/^moved up: /, '')}).`

/** A later message (or a failed review): moves the pick up when the work is stuck. */
export function noteAutoMessage(chatId: string, message: string, failed = false): AutoPick | null {
  const had = autoPickOf(chatId)
  if (!had) return null
  const { pick, moved } = autoAfterMessage(had, message, models(), failed)
  if (pick !== had) keep(chatId, pick)
  if (moved) broadcastToWindows('chat:notice', { chatId, text: movedUpLine(pick) })
  return pick
}
