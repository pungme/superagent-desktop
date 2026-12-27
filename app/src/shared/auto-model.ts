/**
 * "Auto" in the Model menu: the model by how hard the task is (2026-12-22, "auto model picking mode
 * where it pick the right model for the right task").
 *
 * Opt-in, Claude only. The pick is made ONCE, on a chat's first message or an agent's brief, and then
 * kept: each model has its own prompt cache (code.claude.com/docs/en/prompt-caching, "Switching
 * models"), so a switch re-reads the whole conversation. Our own logs, 8-22 Dec 2026: the call after a
 * mid-conversation switch reads 12% from the cache and costs $0.60 (median, 195k tokens), a call on the
 * same model reads 99% and costs $0.04. So it never moves down, and moves up one step only when the
 * work is clearly stuck (`saysStuck` twice, or a failed review), or a small-model chat gets harder work.
 *
 * Three levels, each the current model of a family in the list the CLI reports: easy = Haiku, normal =
 * Sonnet, hard = Opus. Never Fable: it costs twice Opus, and Auto is there to spend less. When the
 * words do not say, the answer is hard: a wrong step down costs quality, a wrong step up only money.
 *
 * Shared between main and renderer, so no Electron or Node imports.
 */
import { modelBelongsTo } from './agent-provider'
import { isAppleModel } from './apple-chat'
import { modelFamily } from './model-fallback'

/** What `chats.model` / `cove.model` hold for Auto. Never handed to a CLI (main/agent.ts resolves it). */
export const AUTO_MODEL = 'auto'
/** kv, main-owned: what Auto picked for a chat, and the model the chat had before Auto. */
export const AUTO_PICK_KEY = 'model.auto.pick:'
export const AUTO_FROM_KEY = 'model.auto.from:'
export const isAutoModel = (m: string | null | undefined): boolean => m === AUTO_MODEL

export const DIFFICULTIES = ['easy', 'normal', 'hard'] as const
export type Difficulty = (typeof DIFFICULTIES)[number]
const rank = (d: Difficulty): number => DIFFICULTIES.indexOf(d)

export interface AutoPick {
  /** Passed as --model; '' = Default. */
  id: string
  label: string
  /** null: nothing was judged (a chat already under way, a Conductor's Main). */
  level: Difficulty | null
  /** A few words, shown in the Model menu. */
  why: string
  /** Messages so far that said the work is still not right. */
  strikes?: number
}

/** A model Auto may run: '' (Default) or one of Claude's, never another agent's or Apple's. */
export const autoCanRun = (id: string): boolean =>
  !isAutoModel(id) && modelBelongsTo(id, 'claude') && !isAppleModel(id)

/** The pick as kept in kv; null when there is none, or it names another agent's model. */
export function readAutoPick(json: string | null | undefined): AutoPick | null {
  try {
    const v = JSON.parse(json ?? 'null') as AutoPick | null
    return v && typeof v.id === 'string' && autoCanRun(v.id) ? v : null
  } catch {
    return null
  }
}

/** Words Superagent or the Conductor puts around the task: they say nothing about how hard it is. */
function taskOnly(text: string): string {
  return text
    // The person's last message, quoted above a brief that says what to do about it.
    .replace(/The person's own words \(verbatim\)\.[^\n]*\n(?:>[^\n]*\n?)*/g, ' ')
    .replace(/The person also wrote this turn;[^\n]*\n(?:>[^\n]*\n?)*/g, ' ')
    .replace(/^[>\s]*\(\/loop,[^\n]*$/gm, ' ')
    .replace(/^\s*ROLE: \w+[^\n]*$/gm, ' ')
    .replace(/\[[^\]\n]*(?:attached|Superagent)[^\]\n]*\]/g, ' ')
    // What is ruled out is not the task: "no release", "do not touch the payment code".
    .replace(/\b(?:no|not|never|without|don'?t|do not)\b[^.;\n]{0,80}/gi, ' ')
    .trim()
}

/** Getting these wrong hurts people, money or data. */
const RISKY =
  /\b(secur\w+|vulnerab\w*|exploit\w*|auth(?:entication|ori[sz]ation)?|oauth|encrypt\w*|payments?|payouts?|billing|invoic\w*|refund\w*|gdpr|data ?loss|lost data|migrat\w*|prod(?:uction)? (?:database|db|data)|access control)\b/i
/** A release job, by its title: a slip reaches everyone. */
const RELEASE = /\b(releas(?:e|es|ing)|testflight|app store|deploy\w*|go live)\b/i
/** Work that takes thinking rather than typing. */
const HARD =
  /\b(architect\w*|root cause|(?:find|figure|work) (?:out )?why|race condition|deadlock\w*|memory leak\w*|crash\w*|freez\w*|hangs?|hanging|stuck|intermittent\w*|flak\w+|sometimes|randomly|concurren\w*|algorithm\w*|performance|optimi[sz]\w*|RAM|CPU|memory use|(?:too|very|super|so) slow|slow(?:ness|downs?)|refactor\w*|rewrit\w*|redesign\w*|rework\w*|from scratch|plan it first|regression\w*|investigat\w*|deep research|whole (?:app|platform|system|codebase)|(?:finish|polish|build) every\w*)\b/i
/** Little to get wrong, and quick to see when it is. */
const EASY =
  /\b(typos?|spelling|renam\w*|re-?word\w*|wording|(?:change|update|replace|fix|shorten) the (?:text|copy|label|title|caption|wording|link|date|year)|look ?up|where is|what is the (?:name|url|link|path|version|date|price)|which (?:file|version|branch)|list (?:the|all|every)|translate (?:this|the)|format (?:this|the))\b/i
const CHANGE =
  /\b(add|build|chang\w*|creat\w*|fix\w*|implement\w*|make|move|remov\w*|replace|show|hide|support|updat\w*|wire|writ\w*|check|review|test|verify|compare|find|read)\b/i

/** Longer than this, or with this many steps, is a big job whatever its words. */
const LONG_BRIEF = 4500
const MANY_STEPS = 7
const EASY_MAX = 700

export interface TaskText {
  title?: string | null
  text: string
  /** The Conductor's role for the agent. */
  role?: string | null
  reviewer?: boolean
  /** What the Conductor said when it started the agent. */
  said?: Difficulty | null
}

const REVIEWER = /^\s*(?:ROLE: reviewer\b|you are an? (?:independent )?reviewer\b)/i

/** How hard a task is by its words alone, and why in a few words. */
export function difficultyByRules(t: TaskText): { level: Difficulty; why: string; risky?: boolean } {
  const text = taskOnly(t.text)
  // The title and the opening say what the job is; further down a brief lists context and rules.
  const ask = `${t.title ?? ''}\n${text.slice(0, 700)}`
  const risk = RISKY.exec(ask)
  const reviewer = t.reviewer || t.role === 'reviewer' || REVIEWER.test(t.text)
  if (t.role === 'release' || (!reviewer && RELEASE.test(t.title ?? '')))
    return { level: 'hard', why: 'a release', risky: true }
  if (risk) return { level: 'hard', why: `touches ${risk[0].toLowerCase()}`, risky: true }
  if (reviewer) return { level: 'normal', why: 'a review' }
  const hard = HARD.exec(ask)
  if (hard) return { level: 'hard', why: `hard work (“${hard[0].toLowerCase()}”)` }
  if (text.length > LONG_BRIEF) return { level: 'hard', why: 'a big job' }
  if ((text.match(/^\s*(?:\d+[.)]|[-*•])\s/gm) ?? []).length >= MANY_STEPS)
    return { level: 'hard', why: 'many steps' }
  if (EASY.test(`${t.title ?? ''}\n${text.slice(0, 250)}`) && text.length <= EASY_MAX) return { level: 'easy', why: 'a small task' }
  if (t.role === 'researcher') return { level: 'normal', why: 'a look-up' }
  if (t.role === 'builder' || CHANGE.test(ask)) return { level: 'normal', why: 'ordinary work' }
  return { level: 'hard', why: 'not clear how hard' }
}

/**
 * The level to use. The Conductor read the whole request, so its word counts over the rules', except
 * downwards on work that is risky by its words: then the higher one.
 */
export function taskDifficulty(t: TaskText): { level: Difficulty; why: string } {
  const r = difficultyByRules(t)
  if (!t.said) return { level: r.level, why: r.why }
  if (r.risky && rank(r.level) > rank(t.said)) return { level: r.level, why: r.why }
  const word = { easy: 'a small task', normal: 'ordinary work', hard: 'hard work' }[t.said]
  return { level: t.said, why: word }
}

export interface ListedModel {
  id: string
  label: string
  older?: boolean
}

/** Cheapest first: where each level starts looking, always upwards from there. */
const LADDER = ['haiku', 'sonnet', 'opus'] as const

/** The listed model for a level: its family's current one, else the next one up; null = none listed. */
export function modelForLevel(level: Difficulty, models: readonly ListedModel[]): ListedModel | null {
  const current = models.filter((m) => m.id && !m.older && !isAutoModel(m.id))
  for (const fam of LADDER.slice(rank(level))) {
    const m = current.find((x) => modelFamily(x.id) === fam)
    if (m) return m
  }
  return null
}

/** The pick for a task; a list without any of the families leaves the chat on Default. */
export function autoPick(t: TaskText, models: readonly ListedModel[]): AutoPick {
  const { level, why } = taskDifficulty(t)
  const m = modelForLevel(level, models)
  return { id: m?.id ?? '', label: m?.label ?? 'Default', level, why }
}

const STUCK =
  /\b(still (?:not|broken|fail\w*|wrong|the same|happen\w*|there|doesn'?t|isn'?t|can'?t)|(?:is|are|was)(?:n'?t| not) (?:fixed|working)|not fixed|(?:doesn'?t|does not|didn'?t|did not) (?:work|fix|help)|same (?:bug|problem|error|issue)|broken again|fail(?:s|ed|ing) again|VERDICT: fail)/i

/** A message that says the work is still not right. */
export const saysStuck = (message: string): boolean => STUCK.test(message)

/** How many such messages before it moves up a step. */
export const STRIKES_TO_MOVE_UP = 2

/**
 * A later message to a chat on Auto: its pick after it, `moved` when the model changes. Only ever up.
 * `failed`: a reviewer failed the work, which is proof enough by itself.
 */
export function autoAfterMessage(
  pick: AutoPick,
  message: string,
  models: readonly ListedModel[],
  failed = false
): { pick: AutoPick; moved: boolean } {
  if (!pick.level || pick.level === 'hard') return { pick, moved: false }
  const up = (level: Difficulty, why: string): { pick: AutoPick; moved: boolean } | null => {
    const m = modelForLevel(level, models)
    if (!m || m.id === pick.id) return null
    return { pick: { id: m.id, label: m.label, level, why, strikes: 0 }, moved: true }
  }
  const next: Difficulty = pick.level === 'easy' ? 'normal' : 'hard'
  const strikes = (pick.strikes ?? 0) + (failed ? STRIKES_TO_MOVE_UP : saysStuck(message) ? 1 : 0)
  if (strikes >= STRIKES_TO_MOVE_UP) {
    const r = up(next, failed ? 'moved up: the review failed' : 'moved up: it was stuck')
    if (r) return r
  }
  // The small model was for a small task; this message is plainly more than that.
  if (pick.level === 'easy') {
    const now = difficultyByRules({ text: message })
    if (now.level !== 'easy' && now.why !== 'not clear how hard') {
      const r = up(now.level, `moved up: ${now.why}`)
      if (r) return r
    }
  }
  return { pick: strikes === (pick.strikes ?? 0) ? pick : { ...pick, strikes }, moved: false }
}

/** What the Auto row of the Model menu says. */
export function autoHint(pick: AutoPick | null, conductorMain: boolean): string {
  if (conductorMain) return 'New agents each get a model that fits their task. This chat keeps its own'
  if (!pick) return 'Small model for easy tasks, a bigger one for hard ones'
  return `${pick.label}: ${pick.why}. Pick another any time`
}
