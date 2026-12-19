import { describe, expect, it } from 'vitest'
import type { AgentProvider } from '../shared/agent-provider'
import { modelSetLine, resolveDefaultModel, setAgentModel, type ModelSetDeps } from './model-set'

const CLAUDE = [
  { id: '', label: 'Default', hint: 'Opus 5.5' },
  { id: 'opus', label: 'Opus 5.5', hint: '' },
  { id: 'fable', label: 'Fable 5.2', hint: '' },
  { id: 'sonnet', label: 'Sonnet 5.5', hint: '' },
  { id: 'claude-opus-4-8', label: 'Opus 4.8', hint: '', older: true }
]

function fake(provider: AgentProvider = 'claude', busy = false, running = true) {
  const models = new Map<string, string | null>([['c1', null]])
  const applied: { chatId: string; model: string; busy: boolean }[] = []
  const deps: ModelSetDeps = {
    providerOf: () => provider,
    modelsFor: async (p) => (p === 'claude' ? CLAUDE : null),
    getChatModel: (id) => models.get(id) ?? null,
    setChatModel: (id, m) => void models.set(id, m),
    busy: () => busy,
    apply: (chatId, model, b) => {
      applied.push({ chatId, model, busy: b })
      return !running ? 'next-start' : b ? 'after-turn' : 'restarted'
    }
  }
  return { deps, models, applied }
}

describe('setAgentModel', () => {
  it('stores the picker id and restarts an idle agent', async () => {
    const f = fake()
    const r = await setAgentModel('c1', 'fable', f.deps)
    expect(r).toMatchObject({ ok: true, id: 'fable', how: 'restarted' })
    expect(f.models.get('c1')).toBe('fable')
    expect(f.applied).toEqual([{ chatId: 'c1', model: 'fable', busy: false }])
    expect(modelSetLine('#101', r)).toMatch(/on Fable 5.2 now/)
  })
  it('waits for a running turn', async () => {
    const f = fake('claude', true)
    const r = await setAgentModel('c1', 'sonnet 5.5', f.deps)
    expect(r).toMatchObject({ ok: true, id: 'sonnet', how: 'after-turn' })
    expect(modelSetLine('#101', r)).toMatch(/when its running turn ends/)
  })
  it('Default stores null, as the picker does', async () => {
    const f = fake()
    f.models.set('c1', 'fable')
    const r = await setAgentModel('c1', 'default', f.deps)
    expect(r).toMatchObject({ ok: true, id: '' })
    expect(f.models.get('c1')).toBeNull()
  })
  it('does nothing when it is already there', async () => {
    const f = fake()
    f.models.set('c1', 'opus')
    const r = await setAgentModel('c1', 'Opus', f.deps)
    expect(r).toMatchObject({ ok: true, how: 'same' })
    expect(f.applied).toEqual([])
  })
  it('refuses a model the CLI does not have, listing the valid ones', async () => {
    const f = fake()
    const r = await setAgentModel('c1', 'gpt-5', f.deps)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/Claude offers: default, Opus 5.5 \(opus\), Fable 5.2 \(fable\)/)
    expect(f.models.get('c1')).toBeNull()
  })
  it('says so when the agent has not listed its models', async () => {
    const f = fake('codex')
    const r = await setAgentModel('c1', 'gpt-5', f.deps)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/Codex has not said/)
  })
})

describe('resolveDefaultModel', () => {
  it('resolves against the Claude list', async () => {
    expect(await resolveDefaultModel('fable', async () => CLAUDE)).toMatchObject({ ok: true, id: 'fable' })
    expect(await resolveDefaultModel('haiku', async () => null)).toMatchObject({ ok: true, id: 'haiku' })
  })
})
