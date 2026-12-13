import { afterEach, describe, expect, it } from 'vitest'
import guard from './node-guard'

const real = process.versions.node
const setNode = (v: string): void => {
  Object.defineProperty(process.versions, 'node', { value: v, configurable: true })
}

describe('node guard', () => {
  afterEach(() => setNode(real))
  it('stops the run on a Node older than 22, before any addon can crash a worker', () => {
    setNode('20.11.0')
    expect(() => guard()).toThrow(/Node 22 or newer/)
  })
  it('lets Node 22+ through', () => {
    setNode('22.1.0')
    expect(() => guard()).not.toThrow()
  })
})
