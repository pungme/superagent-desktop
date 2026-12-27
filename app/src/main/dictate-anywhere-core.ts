import {
  acceptRewrite,
  classifyContext,
  refusedContext,
  rewriteInstructions,
  rewritePrompt,
  styleRule,
  tidyByRule,
  type ContextKind,
  type FocusContext
} from '../shared/dictation-context'

/**
 * Dictate anywhere, the order of things (no Electron; the wiring is dictate-anywhere.ts):
 *
 *   press 1 (idle)       read WHERE the person is (app, field, page), check it may be dictated
 *                        into, check the microphone, start listening
 *   press 2 (listening)  stop, take the words, shape them for the place with the local model
 *                        (or by rule), put them in the field that had the focus at press 1
 *
 * The place is read at press 1 and the insert is tied to that app's process: if the person has
 * moved to another app or another field while the words were being worked out, nothing is typed.
 */

export type FocusRead = FocusContext & { pid?: number; field?: string; untrusted?: boolean }

export interface DictateDeps {
  readContext(): Promise<FocusRead | null>
  /** The system's own Accessibility prompt (the person answers it). */
  requestAccessibility(): Promise<void>
  micOk(): Promise<boolean>
  startListening(): Promise<boolean>
  /** Stop and give the words heard ('' when none). */
  stopListening(): Promise<string>
  /** The local model's answer, or null. */
  rewrite(prompt: string, instructions: string): Promise<string | null>
  insert(text: string, pid?: number, field?: string): Promise<{ ok: boolean; why?: string }>
  /** One short line to the person (a notification). */
  say(line: string): void
  cue(kind: 'start' | 'done' | 'fail'): void
  denied(): { id: string; name: string }[]
}

export type DictateState = 'idle' | 'listening' | 'working'

export interface DictateOutcome {
  kind: ContextKind
  text: string
  how: 'model' | 'rule'
  inserted: boolean
}

export const REWRITE_TIMEOUT_MS = 4000

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(fallback)
      }
    )
  })
}

export interface DictateEngine {
  state(): DictateState
  press(): Promise<void>
  cancel(): Promise<void>
  describe(kind: ContextKind): string
}

export function createDictateAnywhere(
  deps: DictateDeps,
  onDone?: (o: DictateOutcome) => void
): DictateEngine {
  let state: DictateState = 'idle'
  let where: FocusRead | null = null

  async function begin(): Promise<void> {
    const ctx = await deps.readContext()
    if (!ctx) return deps.say('Could not see which app you are in.')
    if (ctx.untrusted) {
      await deps.requestAccessibility()
      return deps.say(
        'Allow Superagent in the prompt that just opened, then press the shortcut again.'
      )
    }
    const refused = refusedContext(ctx, deps.denied())
    if (refused) return deps.say(`Not dictating into ${refused}.`)
    if (!ctx.editable) return deps.say('Click into a text field first, then press the shortcut.')
    if (!(await deps.micOk())) return deps.say('Superagent needs the microphone to dictate.')
    where = ctx
    state = 'listening'
    deps.cue('start')
    if (!(await deps.startListening())) {
      state = 'idle'
      where = null
      deps.cue('fail')
      deps.say('Dictation could not start.')
    }
  }

  async function finish(): Promise<void> {
    const ctx = where
    state = 'working'
    where = null
    try {
      const raw = (await deps.stopListening()).trim()
      if (!raw || !ctx) {
        deps.cue('fail')
        return deps.say('Heard nothing.')
      }
      const kind = classifyContext(ctx)
      const answer = await withTimeout(
        deps.rewrite(rewritePrompt(raw), rewriteInstructions(kind, ctx)),
        REWRITE_TIMEOUT_MS,
        null
      )
      const text = acceptRewrite(raw, answer, kind)
      if (!text) {
        deps.cue('fail')
        return deps.say('Heard nothing.')
      }
      const r = await deps.insert(text, ctx.pid, ctx.field)
      if (!r.ok) {
        deps.cue('fail')
        deps.say(
          r.why === 'app changed'
            ? 'You switched apps, so nothing was typed.'
            : r.why === 'field changed'
              ? 'You moved to another field, so nothing was typed.'
              : r.why === 'password field'
                ? 'Not dictating into a password field.'
                : `Could not type it (${r.why ?? 'unknown'}).`
        )
      } else deps.cue('done')
      onDone?.({
        kind,
        text,
        how: answer && text !== tidyByRule(raw, kind) ? 'model' : 'rule',
        inserted: r.ok
      })
    } finally {
      state = 'idle'
    }
  }

  return {
    state: (): DictateState => state,
    /** One press of the shortcut. */
    async press(): Promise<void> {
      if (state === 'working') return
      if (state === 'listening') return finish()
      state = 'working'
      try {
        await begin()
      } finally {
        if (state === 'working') state = 'idle'
      }
    },
    /** Esc / quit: give the microphone back without typing anything. */
    async cancel(): Promise<void> {
      if (state !== 'listening') return
      where = null
      state = 'idle'
      await deps.stopListening().catch(() => '')
    },
    describe: (kind: ContextKind): string => styleRule(kind).label
  }
}
