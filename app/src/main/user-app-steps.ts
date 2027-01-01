import type { AppAgentState, AppGiven, AppStarted } from '../shared/user-apps'
import type { Kept } from './user-app-start'

/**
 * What one ready app does itself around a start, in code of its own (docs/agent-notes/app-start.md).
 * It registers once, from its own file; the shared start (user-app-start.ts) asks here and knows no app by name.
 * Every step runs only for the person's own action in Superagent's window. Nothing in a page or an agent's tool leads here.
 */
export interface AppSteps {
  /** Before anything else, also for "Try again": checks, a folder made. `why` stops it there; `mail`: with "Connect Apple Mail". */
  ready?: (a: StepApp, given: AppGiven, kept: Kept) => Promise<{ why: string; mail?: true } | undefined>
  /** Its own words for the job. `done` runs once the agent has them. Undefined: the catalog's `say`, as for every app. Not asked for "Try again". */
  begin?: (a: StepApp, given: AppGiven, kept: Kept) => Promise<{ what: string; text: string; done?: () => void } | { why: string } | undefined>
  /** The button of an entry whose work belongs in a conversation of its own (AppStart.open.apart). */
  apart?: (id: string, item: string) => Promise<AppStarted>
  /** A start that `ready` let through and that still did not happen: puts back what it set. */
  over?: (id: string) => void
  /** What a start for a month begins with (AppStart.month). Asked often: nothing slow. */
  offer?: (a: StepApp) => AppAgentState['offer']
  /** One true line under each project (AppStart.tiles), by its path. */
  lines?: (paths: string[]) => Promise<Record<string, string>>
}
export interface StepApp {
  id: string
  catalogId: string | null
  chatId: string
}

const STEPS = new Map<string, AppSteps>()
export const registerAppSteps = (catalogId: string, steps: AppSteps): void => void STEPS.set(catalogId, steps)
/** Only for ours: a received or made app never gets a step, whatever it calls itself. */
export const stepsOf = (a: { origin: string; catalogId: string | null } | undefined): AppSteps | undefined =>
  a?.origin === 'ours' && a.catalogId ? STEPS.get(a.catalogId) : undefined
