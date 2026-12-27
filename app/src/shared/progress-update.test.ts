import { describe, expect, it } from 'vitest'
import { progressUpdates } from './progress-update'

const block = (thinking: string): Record<string, unknown> => ({ type: 'thinking', thinking, signature: 's' })
const ev = (content: unknown[], more: object): Record<string, unknown> => ({ type: 'assistant', message: { id: 'm1', content }, ...more })

describe('progress updates (Opus 5.6 sends longer notes between steps as thinking)', () => {
  it('takes the blocks the CLI marks, or every one with text when only updates have text', () => {
    expect(progressUpdates(ev([block('Omit cuts a shot.\n\n')], { narration_block_indexes: [0], thinking_display: 'updates' }))).toEqual(['Omit cuts a shot.'])
    expect(progressUpdates(ev([block(''), block('Omit cuts a shot.')], { thinking_display: 'updates' }))).toEqual(['Omit cuts a shot.'])
  })
  it('leaves reasoning alone: summaries, unmarked blocks, sub-block text, the cut-off stand-in', () => {
    expect(progressUpdates(ev([block('Weighing it up')], { thinking_display: 'summarized' }))).toEqual([])
    expect(progressUpdates(ev([block('Weighing it up')], {}))).toEqual([])
    expect(progressUpdates(ev([block('Reasoning'), block('Said')], { narration_block_indexes: [1] }))).toEqual(['Said'])
    expect(progressUpdates(ev([block('This part of the response was interrupted before it finished.')], { thinking_display: 'updates' }))).toEqual([])
  })
})
