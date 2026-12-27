import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type Database from 'better-sqlite3'
import { z } from 'zod'
import { agentMark, PICKABLE_TOPICS } from '../shared/conductor'
import type { AgentGroup } from '../shared/agent-groups'
import { TITLE_BY_KEY, TITLE_BY_PERSON_AT_KEY } from '../shared/agent-title'
import { askedFor, type AskedField, type SaidMessage } from '../shared/person-intent'
import type { FavoriteRow } from './favorites'
import { reviewedLabel } from '../shared/review-words'
import {
  restoreSaved,
  setKeepOff,
  setSessionIcon,
  setSummary,
  type SavedState
} from './conductor-store'
import {
  changeFields,
  describeFields,
  editsOf,
  fieldName,
  flag,
  oneOf,
  show,
  text,
  undoEdit,
  type Done,
  type Editable,
  type FieldDeps,
  type Gate,
  type Target,
  type Value
} from './session-fields'

type Answer = { content: { type: 'text'; text: string }[]; isError?: boolean }
/** A conductor_* handler, called from inside with the arguments its schema would have let through. */
export type Op = (
  args: Record<string, unknown>,
  from?: { atWrite: Gate }
) => Promise<Answer> | Answer
/** The gate a handler called from here writes through; called by the Conductor itself it just writes. */
export const gateOf = (from: unknown): Gate =>
  (from as { atWrite?: Gate } | undefined)?.atWrite ?? ((write) => write())

export interface FieldHost {
  db: () => Database.Database
  /** Another conductor_* tool: it keeps its own guards, side effects and words. */
  op: (name: string) => Op
  find: (ref: { ticket?: number; key?: string; chatId?: string }) => { chatId: string } | undefined
  target: (chatId: string) => Target | null
  /** Something of the agent runs now. */
  active: (chatId: string) => boolean
  /** What the person wrote to the Conductor lately, oldest first or not. */
  personSaid: () => SaidMessage[]
  nameOf: (t: Target) => string
  groups: () => AgentGroup[]
  /** When it last said or was told something: a mark from before that is not put back over it. */
  lastEvent: (chatId: string) => number
  model: (chatId: string) => string | null
  account: (chatId: string) => { id: string; name: string; picked: boolean } | null
  /** How often its account was set, the same one too. */
  accountSets: (chatId: string) => number
  moveAccountBack: (chatId: string, id: string, picked: boolean, gate: Gate) => Promise<Done>
  kv: {
    get: (k: string) => string | null | undefined
    set: (k: string, v: string) => void
    del: (k: string) => void
  }
  setTitle: (chatId: string, title: string) => void
  pin: {
    read: (chatId: string) => { on: boolean; at: number | null }
    write: (chatId: string, on: boolean, at?: number | null) => void
  }
  favorite: {
    read: (chatId: string) => boolean
    write: (chatId: string, on: boolean, gate: Gate) => Promise<void>
    /** Whose it is (starred by hand, added by itself, taken out by hand) and since when. */
    whole: (chatId: string) => FavoriteRow | null
    restore: (chatId: string, was: FavoriteRow, gate: Gate) => Promise<void>
  }
  refresh: () => void
}

/** When the person last switched auto-continue themselves (ms). */
export const KEEP_BY_HAND = 'conductor.keepByHand:'

const STATES = ['done', 'later', 'waiting', 'needs-you', 'idle'] as const
const fine: Done = { ok: true, text: '' }

/** The fields that can be changed. Each goes through the operation that already guards it. */
export function editableFields(h: FieldHost): Record<string, Editable> {
  const told = (r: Answer): Done => {
    return {
      ok: !r.isError,
      text: r.content
        .map((c) => c.text)
        .join(' ')
        .replace(/\s*\[agent:[^\]]*\]/g, '')
    }
  }
  /** An operation that writes at once, before it waits for anything. */
  const via = async (gate: Gate, name: string, args: Record<string, unknown>): Promise<Done> =>
    told(await gate(() => h.op(name)(args)))
  /** One that waits first: it writes through the gate itself (`gateOf`). */
  const viaLate = async (gate: Gate, name: string, args: Record<string, unknown>): Promise<Done> =>
    told(await h.op(name)(args, { atWrite: gate }))
  const id = (t: Target): string => t.row.chatId
  /**
   * The person's own setting: only their order for exactly this agent, field and value lifts it, and once. What
   * they set by hand after those words, and a change already made on them, stand.
   */
  const ordered = (t: Target, c: { value: Value; quote?: string }, field: AskedField): boolean => {
    const agent = { ticket: t.row.ticket, key: t.card.key, title: t.row.title }
    const said = askedFor(h.personSaid(), c.quote, Date.now(), agent, field, c.value)
    if (!said) return false
    const byHand =
      field === 'state'
        ? t.row.saved?.at
        : field === 'auto_continue'
          ? Number(h.kv.get(KEEP_BY_HAND + id(t)))
          : field === 'title'
            ? Number(h.kv.get(TITLE_BY_PERSON_AT_KEY + id(t)))
            : 0
    if ((byHand || 0) > said.ts) return false
    return !editsOf(h.db(), id(t), 1000).some((e) => e.field === field && e.at >= said.ts)
  }
  const theirs = (what: string, t: Target, like: string): string =>
    `${what}: it is theirs. Only their own order for exactly this lifts it, once, like "${like.replace('#', `#${t.row.ticket}`)}", verbatim in person_quote. Speaking of the agent is not an order`
  const save = (gate: Gate, f: () => void): Done => {
    gate(f)
    h.refresh()
    return fine
  }
  const quietly = (chatId: string): string => TITLE_BY_KEY + chatId

  return {
    title: {
      takes: 'a noun phrase for the work, at most 80 characters',
      read: (t) => t.row.title || null,
      parse: text(80),
      held: (t, c) =>
        h.kv.get(quietly(id(t))) === 'person' && !ordered(t, c, 'title')
          ? theirs('the person gave this title', t, `rename # to ${c.value}`)
          : null,
      set: (t, c, gate) => via(gate, 'conductor_rename_session', { chatId: id(t), title: c.value }),
      // With the time of the person's last rename: renamed away and back by hand is not the same title.
      snap: (t) => ({
        title: t.row.title,
        by: h.kv.get(quietly(id(t))) ?? null,
        byPersonAt: h.kv.get(TITLE_BY_PERSON_AT_KEY + id(t)) ?? null
      }),
      restore: (t, was, gate) =>
        save(gate, () => {
          const w = was as { title: string; by: string | null }
          h.setTitle(id(t), w.title)
          if (w.by) h.kv.set(quietly(id(t)), w.by)
          else h.kv.del(quietly(id(t)))
        })
    },
    summary: {
      takes:
        'one or two lines on where it stands, at most 400 characters; its next report writes a new one',
      read: (t) => t.row.summary || null,
      parse: text(400),
      set: (t, c, gate) => via(gate, 'conductor_note_session', { chatId: id(t), summary: c.value }),
      snap: (t) => t.row.summary,
      restore: (t, was, gate) => save(gate, () => setSummary(h.db(), id(t), was as string))
    },
    icon: {
      takes: `auto, or one of ${PICKABLE_TOPICS.join(', ')}`,
      read: (t) => t.row.icon ?? 'auto',
      parse: oneOf(['auto', ...PICKABLE_TOPICS]),
      set: (t, c, gate) =>
        via(gate, 'conductor_set_session_icon', { chatId: id(t), icon: c.value }),
      snap: (t) => t.row.icon,
      restore: (t, was, gate) =>
        save(gate, () => setSessionIcon(h.db(), id(t), was as string | null))
    },
    state: {
      takes: `${STATES.join(', ')}, with why and note as the words on its card; done needs its own finished report or the person's words (person_quote)`,
      open: true,
      read: (t) => t.card.state ?? t.card.status,
      parse: oneOf(STATES),
      held: (t, c) =>
        h.active(id(t))
          ? 'it is working now, and its state follows its turn. Stop it or wait for it to finish'
          : t.row.saved?.by === 'person' && !ordered(t, c, 'state')
            ? theirs('the person set this state by hand', t, `mark # ${c.value}`)
            : null,
      set: (t, c, gate) =>
        via(gate, 'conductor_mark_session', {
          chatId: id(t),
          state: c.value,
          ...(c.why ? { why: c.why } : {}),
          ...(c.note ? { note: c.note } : {}),
          ...(c.value === 'done' && c.quote
            ? { person_confirmed: true, person_quote: c.quote }
            : {})
        }),
      snap: (t) => ({ saved: t.row.saved, last: h.lastEvent(id(t)) }),
      restore: (t, was, gate) =>
        h.active(id(t))
          ? { ok: false, text: 'It is working now, and its state follows its turn.' }
          : save(gate, () =>
              restoreSaved(h.db(), id(t), (was as { saved: SavedState | null }).saved)
            )
    },
    state_note: {
      takes: 'one line on the card beside a state set by hand, at most 140 characters',
      open: true,
      read: (t) => t.row.saved?.note || null,
      parse: text(140),
      held: (t, c) =>
        t.row.saved?.by !== 'conductor'
          ? t.row.saved?.by === 'person'
            ? 'the person set this state and its note: they are theirs. When they order another state, change state and give the note with it'
            : 'a note stands beside a state set by hand, and this one is read from its report: change state and give the note with it'
          : reviewedLabel(String(c.value))
            ? "that is how a review's own outcome reads"
            : null,
      set: (t, c, gate) =>
        save(gate, () => restoreSaved(h.db(), id(t), { ...t.row.saved!, note: String(c.value) })),
      snap: (t) => t.row.saved,
      restore: (t, was, gate) =>
        save(gate, () => restoreSaved(h.db(), id(t), was as SavedState | null))
    },
    group: {
      takes: 'the name of a group (made when it is new), or none',
      read: (t) => h.groups().find((g) => g.members.includes(id(t)))?.name ?? null,
      parse: (v) => {
        if (v === null || (typeof v === 'string' && /^none$/i.test(v.trim())))
          return { ok: true, value: null }
        const p = text(32)(v)
        return p.ok
          ? {
              ok: true,
              value:
                h.groups().find((g) => g.name.toLowerCase() === String(p.value).toLowerCase())
                  ?.name ?? p.value
            }
          : p
      },
      set: (t, c, gate) =>
        c.value === null
          ? via(gate, 'conductor_group', { action: 'remove', agents: [`#${t.row.ticket}`] })
          : via(gate, 'conductor_group', {
              action: 'create',
              name: c.value,
              agents: [`#${t.row.ticket}`]
            }),
      snap: (t) => {
        const g = h.groups().find((x) => x.members.includes(id(t)))
        return g ? { name: g.name, icon: g.icon ?? null } : null
      },
      restore: (t, was, gate) => {
        const w = was as { name: string; icon: string | null } | null
        return w
          ? via(gate, 'conductor_group', {
              action: 'create',
              name: w.name,
              ...(w.icon ? { icon: w.icon } : {}),
              agents: [`#${t.row.ticket}`]
            })
          : via(gate, 'conductor_group', { action: 'remove', agents: [`#${t.row.ticket}`] })
      }
    },
    keep_going_until_done: {
      takes: 'true or false',
      open: true,
      read: (t) => t.row.keepUntilDone,
      parse: flag,
      set: (t, c, gate) =>
        via(gate, 'conductor_keep_going_until_done', { chatId: id(t), on: c.value }),
      snap: (t) => t.row.keepUntilDone,
      restore: (t, was, gate) =>
        via(gate, 'conductor_keep_going_until_done', { chatId: id(t), on: was })
    },
    auto_continue: {
      takes: 'true or false: Superagent sends it on when it stops early',
      open: true,
      read: (t) => !t.row.keepOff,
      parse: flag,
      held: (t, c) =>
        c.value === true && t.row.keepOff && !ordered(t, c, 'auto_continue')
          ? theirs(
              'switched off, which is how the person leaves an agent alone',
              t,
              'turn auto-continue on for #'
            )
          : null,
      set: (t, c, gate) => save(gate, () => void setKeepOff(h.db(), id(t), c.value === false)),
      // With when the person last switched it: off, on and off again by them is not the off undo knows.
      snap: (t) => ({ off: t.row.keepOff, person: h.kv.get(KEEP_BY_HAND + id(t)) ?? null }),
      restore: (t, was, gate) =>
        save(gate, () => void setKeepOff(h.db(), id(t), (was as { off: boolean }).off))
    },
    model: {
      takes:
        'a model its agent offers ("opus", "sonnet"), or default; a running turn finishes first',
      open: true,
      read: (t) => h.model(id(t)) || 'default',
      parse: text(80),
      set: (t, c, gate) => viaLate(gate, 'conductor_set_model', { chatId: id(t), model: c.value }),
      snap: (t) => h.model(id(t)) || null,
      restore: (t, was, gate) =>
        viaLate(gate, 'conductor_set_model', {
          chatId: id(t),
          model: (was as string | null) || 'default'
        })
    },
    account: {
      takes: 'the name or id of an account it can run on, or best; a running turn finishes first',
      open: true,
      read: (t) => h.account(id(t))?.name ?? null,
      parse: text(120),
      set: (t, c, gate) =>
        viaLate(gate, 'conductor_set_account', { chatId: id(t), account: c.value }),
      snap: (t) => {
        const a = h.account(id(t))
        return a ? { id: a.id, picked: a.picked } : null
      },
      sets: (t) => h.accountSets(id(t)),
      restore: (t, was, gate) => {
        const w = was as { id: string; picked: boolean } | null
        return w
          ? h.moveAccountBack(id(t), w.id, w.picked, gate)
          : { ok: false, text: 'Its account before is not known.' }
      }
    },
    pinned: {
      takes: "true or false: at the top of the person's sidebar",
      read: (t) => h.pin.read(id(t)).on,
      parse: flag,
      set: (t, c, gate) => save(gate, () => h.pin.write(id(t), c.value === true)),
      snap: (t) => h.pin.read(id(t)),
      restore: (t, was, gate) =>
        save(gate, () =>
          h.pin.write(id(t), (was as { on: boolean }).on, (was as { at: number | null }).at)
        )
    },
    favorite: {
      takes: "true or false: the chat's star (the sidebar's Favorites lists ordinary chats, never agents)",
      read: (t) => h.favorite.read(id(t)),
      parse: flag,
      set: async (t, c, gate) => (await h.favorite.write(id(t), c.value === true, gate), fine),
      snap: (t) => h.favorite.whole(id(t)),
      restore: async (t, was, gate) => (
        await h.favorite.restore(id(t), was as FavoriteRow, gate),
        fine
      )
    }
  }
}

const ref = {
  ticket: z.number().int().optional().describe('The session number, like 101 for #101'),
  key: z.string().max(40).optional().describe('Its ticket key, like WD-299, instead of its number'),
  chatId: z.string().max(100).optional().describe('Its chat id, instead of its number')
}
const value = z.union([z.string().max(400), z.number(), z.boolean(), z.null()])

export function registerSessionFields(server: McpServer, h: FieldHost): void {
  const fields = editableFields(h)
  const deps = (): FieldDeps => ({ db: h.db(), fields, target: h.target })
  const said = (t: string, isError = false, chatId?: string): Answer => ({
    ...(isError ? { isError } : {}),
    content: [{ type: 'text', text: chatId ? `${t} ${agentMark(chatId)}` : t }]
  })
  const lost = (): Answer =>
    said(
      'No session of this project has that number, key or id. conductor_list_sessions shows them.',
      true
    )

  server.registerTool(
    'conductor_session_fields',
    {
      description:
        "Every datapoint of an agent's card with its value now: which ones conductor_update_session can change and what they take, and for the rest why not and what does change them. history: true adds its latest changes (old and new value, why, whether undone) with the number undo takes.",
      inputSchema: {
        ...ref,
        fields: z.array(z.string().max(40)).max(40).optional().describe('Only these'),
        history: z.boolean().optional()
      }
    },
    async (i) => {
      const s = h.find(i)
      const t = s && h.target(s.chatId)
      if (!t) return lost()
      const asked = i.fields?.length ? i.fields.map((n) => fieldName(n, fields)) : null
      const past = i.history
        ? editsOf(h.db(), t.row.chatId, 1000)
            .filter((e) => !asked || asked.includes(e.field))
            .slice(0, 20)
            .map(
              (e) =>
                `${e.id}. ${new Date(e.at).toISOString().slice(0, 16)} ${e.field}: ${show(e.old)} → ${show(e.new)} (${e.reason})${
                  e.undoes ? ` · undid ${e.undoes}` : ''
                }${e.undoneBy ? ` · undone by ${e.undoneBy}` : ''}`
            )
        : null
      return said(
        `${h.nameOf(t)}\n${describeFields(deps(), t, i.fields)}${past ? `\nChanges made with conductor_update_session, newest first:\n${past.join('\n') || 'none'}` : ''}`
      )
    }
  )

  server.registerTool(
    'conductor_update_session',
    {
      description:
        "Correct any changeable datapoint of an agent's card, several at once: title, summary, icon, state, state_note, group, keep_going_until_done, auto_continue, model, account, pinned, favorite. conductor_session_fields shows the values and what cannot be changed (a review's verdict, git and build facts, permissions, closing) and why. Give expect (the value you saw) so nothing is overwritten that moved meanwhile. If one change is refused beforehand none is made. undo: <change number> puts one earlier change back, as long as nothing touched the field since. What the person set themselves is theirs: only their order for exactly that agent, field and value (person_quote) changes it.",
      inputSchema: {
        ...ref,
        changes: z
          .array(
            z.object({
              field: z.string().min(1).max(40),
              value,
              expect: value
                .optional()
                .describe('The value you saw: refused when it is another one now'),
              why: z
                .string()
                .max(200)
                .optional()
                .describe('state only: why it stands there ("waiting on CI")'),
              note: z.string().max(140).optional().describe('state only: one more line on its card')
            })
          )
          .min(1)
          .max(12)
          .optional(),
        undo: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Instead of changes: the number of the change to put back'),
        reason: z.string().min(3).max(300).describe('Why, for the record of changes'),
        person_quote: z
          .string()
          .max(300)
          .optional()
          .describe(
            'The person\'s own words from the last 30 minutes, verbatim, that order exactly this ("rename #142 to …"); a mention of the agent is no order'
          )
      }
    },
    async (i) => {
      if (!!i.undo === !!i.changes)
        return said('Give changes, or undo with one number. Nothing was changed.', true)
      const s = i.ticket != null || i.key || i.chatId ? h.find(i) : undefined
      if (i.undo) {
        if ((i.ticket != null || i.key || i.chatId) && !s) return lost()
        const past = s ? editsOf(h.db(), s.chatId, 1000).some((e) => e.id === i.undo) : true
        if (!past)
          return said(`Change ${i.undo} is not one of this agent's. Nothing was changed.`, true)
        const r = await undoEdit(deps(), i.undo, i.reason)
        return said(r.line, !r.ok, r.chatId)
      }
      const t = s && h.target(s.chatId)
      if (!t) return lost()
      const out = await changeFields(deps(), t.row.chatId, i.changes!, {
        reason: i.reason,
        quote: i.person_quote
      })
      // All refused: the reason comes first, the chat's line already names the agent.
      const none = out.every((o) => !o.ok)
      const lines = out.map((o) => (out.length > 1 || !none ? `- ${o.line}` : o.line)).join('\n')
      return said(none ? lines : `${h.nameOf(t)}\n${lines}`, none, t.row.chatId)
    }
  )
}
