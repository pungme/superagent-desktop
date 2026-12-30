import { describe, expect, it } from 'vitest'
import { createThumbQueue } from './row-thumbs'

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('row thumbnails', () => {
  it('makes two at a time, newest first, and forgets a row that left', async () => {
    const asked: string[] = []
    const finish: (() => void)[] = []
    const q = createThumbQueue(
      (path) =>
        new Promise((resolve) => {
          asked.push(path)
          finish.push(() => resolve(`data:${path}`))
        })
    )
    const got: (string | null)[] = []
    const done = (u: string | null): void => void got.push(u)
    q.request('a', done)
    q.request('b', done)
    q.request('c', done)
    const giveUp = q.request('d', done)
    q.request('e', done)
    expect(asked).toEqual(['a', 'b'])
    giveUp()
    finish[0]()
    await tick()
    expect(asked).toEqual(['a', 'b', 'e'])
    expect(got).toEqual(['data:a'])
    expect(q.get('a')).toBe('data:a')
  })

  it('a failed picture leaves the icon and does not stall the queue', async () => {
    const q = createThumbQueue(async (path) => {
      if (path === 'bad') throw new Error('no')
      return `data:${path}`
    })
    const got: (string | null)[] = []
    q.request('bad', (u) => got.push(u))
    q.request('good', (u) => got.push(u))
    await tick()
    expect(got).toContain(null)
    expect(got).toContain('data:good')
    expect(q.get('bad')).toBeUndefined()
  })
})
