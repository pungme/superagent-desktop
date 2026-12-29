import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noteSimTurn, onSimTurn, readSimTurn } from './sim-orientation'

const ask = vi.fn<(udid: string) => Promise<'portrait' | 'left' | 'right' | null>>()
const heard: string[] = []
let off = (): void => {}
beforeEach(() => {
  vi.stubGlobal('window', { cove: { simOrientation: ask } })
  heard.length = 0
  ask.mockReset()
  off = onSimTurn((u, t) => heard.push(`${u} ${t}`))
})
afterEach(() => {
  off()
  vi.unstubAllGlobals()
})

describe('which way a simulator is turned, shared', () => {
  it('a turn made in the pane reaches the small pictures at once, without asking the device', () => {
    noteSimTurn('A', 'left')
    noteSimTurn('A', 'right')
    expect(heard).toEqual(['A left', 'A right'])
    expect(ask).not.toHaveBeenCalled()
  })
  it('what one reads, all hear', async () => {
    ask.mockResolvedValue('right')
    expect(await readSimTurn('A')).toBe('right')
    expect(heard).toEqual(['A right'])
  })
  it('a read begun before a turn cannot bring the old direction back', async () => {
    let answer = (_: 'left'): void => {}
    ask.mockReturnValue(new Promise((r) => (answer = r)))
    const read = readSimTurn('A')
    noteSimTurn('A', 'right')
    answer('left')
    expect(await read).toBeNull()
    expect(heard).toEqual(['A right'])
  })
  it('another device turning does not spoil a read, and no answer is not told', async () => {
    ask.mockResolvedValue('left')
    const read = readSimTurn('A')
    noteSimTurn('B', 'right')
    expect(await read).toBe('left')
    ask.mockResolvedValue(null)
    expect(await readSimTurn('A')).toBeNull()
    expect(heard).toEqual(['B right', 'A left'])
  })
  it('stops telling who left', () => {
    off()
    noteSimTurn('A', 'left')
    expect(heard).toEqual([])
  })
})
