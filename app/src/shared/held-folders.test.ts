import { describe, expect, it } from 'vitest'
import { buildFolder, heldBy, heldFolders, type HeldChat } from './held-folders'

const P = '/Users/me/proj'
const WT = `${P}/.worktrees/wt-1`
const chat = (o: Partial<HeldChat>): HeldChat => ({ cwd: WT, closed: false, state: null, active: false, ...o })
const held = (path: string, ...chats: HeldChat[]): boolean => heldBy(path, heldFolders(chats))

describe('folders agents hold', () => {
  it('a working or waiting agent holds everything in its copy; a done or closed one nothing', () => {
    const at = `${WT}/app/.build`
    for (const state of ['working', 'waiting', 'needs_you', 'idle', null]) expect(held(at, chat({ state })), String(state)).toBe(true)
    expect(held(at, chat({ state: 'done' }))).toBe(false)
    expect(held(at, chat({ state: 'done', active: true }))).toBe(true)
    expect(held(at, chat({ closed: true }))).toBe(false)
    expect(held(at, chat({ state: 'done' }), chat({ state: 'waiting' }))).toBe(true)
  })
  it('not another agent’s, nor one whose name only starts the same', () => {
    expect(held(`${P}/.worktrees/wt-2/.build`, chat({}))).toBe(false)
    expect(held(`${P}/.worktrees/wt-10/.build`, chat({}))).toBe(false)
  })
  it('a chat in the project folder holds it while it works, but not the other copies under it', () => {
    const main = (active: boolean): HeldChat => chat({ cwd: P, active })
    expect(held(`${P}/.superagent/x/.build`, main(true))).toBe(true)
    expect(held(`${P}/.superagent/x/.build`, main(false))).toBe(false)
    expect(held(`${WT}/.build`, main(true))).toBe(false)
  })
  it('a folder that contains an agent’s folder is held too', () => {
    expect(held(`${P}/.worktrees`, chat({}))).toBe(true)
  })
})

it('build folders by their name, never a copy called like one', () => {
  for (const p of ['.build', '.build-update', 'target', '.pytest_cache', '.ruff_cache']) expect(buildFolder(`${WT}/${p}`), p).toBe(true)
  for (const p of ['.superagent', 'render', '.venv', 'build-notes', 'targets']) expect(buildFolder(`${WT}/${p}`), p).toBe(false)
  expect(buildFolder(`${P}/.worktrees/target`)).toBe(false)
})

it('the shared .superagent of a project is in use while any of its agents works, and only then', () => {
  const chat = (cwd: string, active: boolean): HeldChat => ({ cwd, closed: false, state: 'working', active })
  const target = '/x/proj/.superagent/page/target'
  expect(heldBy(target, heldFolders([chat('/x/proj/.worktrees/wt-1/app', true)]))).toBe(true)
  expect(heldBy(target, heldFolders([chat('/x/proj/.worktrees/wt-1', false)]))).toBe(false)
  expect(heldBy(target, heldFolders([chat('/x/other/.worktrees/wt-1', true)]))).toBe(false)
  expect(heldBy('/x/proj/.build', heldFolders([chat('/x/proj/.worktrees/wt-1', true)]))).toBe(false)
})
