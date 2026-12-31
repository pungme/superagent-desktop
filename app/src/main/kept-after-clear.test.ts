import { beforeEach, expect, it, vi } from 'vitest'

/**
 * An emptied chat counts its events from 1 again. When it reaches the number it had before anybody
 * looked, what was kept for that number (its asks, its cost) must not be the old conversation's.
 */
const h = vi.hoisted(() => ({
  rows: [] as { seq: number; ts: number; kind: string; data: string }[],
  cleared: [] as ((ids: string[]) => void)[]
}))
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./conductor-store', () => ({}))
vi.mock('./store', () => ({
  kvGet: () => null,
  kvSet: () => undefined,
  lastChatEventSeq: () => h.rows.at(-1)?.seq ?? 0,
  glanceChatTexts: () => h.rows,
  onChatsCleared: (f: (ids: string[]) => void) => void h.cleared.push(f),
  wordsDb: () => ({
    prepare: () => ({
      all: (_id: string, after: number) =>
        h.rows
          .filter((r) => r.seq > after && r.kind === 'turn_end')
          .map((r) => ({ ts: r.ts, costUsd: (JSON.parse(r.data) as { costUsd: number }).costUsd }))
    })
  })
}))
const { asksInChat, registerAskIpc } = await import('./asks')
const { keepRunCost, watchRunCosts } = await import('./keep-run-cost')

const say = (question: string, costUsd: number): void => {
  const ask = JSON.stringify({ question, options: [{ label: 'Yes' }, { label: 'No' }] })
  h.rows = [
    { seq: 1, ts: 10, kind: 'assistant', data: JSON.stringify({ text: `\`\`\`ask\n${ask}\n\`\`\`` }) },
    { seq: 2, ts: 20, kind: 'turn_end', data: JSON.stringify({ costUsd }) }
  ]
}
beforeEach(() => {
  h.cleared = []
  registerAskIpc()
  watchRunCosts()
  clear()
  say('Old?', 5)
})
function clear(): void {
  h.cleared.forEach((f) => f(['c']))
}

it('shows no question of the emptied conversation', () => {
  expect(asksInChat('c').map((a) => a.spec.question)).toEqual(['Old?'])
  clear()
  say('New?', 1)
  expect(asksInChat('c').map((a) => a.spec.question)).toEqual(['New?'])
})
it('counts none of its cost', () => {
  expect(keepRunCost('c', 0)).toBe(5)
  clear()
  say('New?', 1)
  expect(keepRunCost('c', 0)).toBe(1)
})
it('reads only what came after the last look', () => {
  expect(keepRunCost('c', 0)).toBe(5)
  h.rows.push({ seq: 3, ts: 30, kind: 'turn_end', data: JSON.stringify({ costUsd: 7 }) })
  expect(keepRunCost('c', 0)).toBe(7)
  expect(keepRunCost('c', 25)).toBe(2)
})
