import { expect, it } from 'vitest'
import { stripSavedAddresses } from './saved-addresses'

it('takes the name and password out of saved tabs and pages, and leaves the rest alone', () => {
  const odd = '[{"id":"a", "initialUrl":"http://a.test/"}]' // its own spacing: not rewritten
  const data = new Map([
    ['paneUrl:w::c', 'http://u:pw-1@a.test/x'],
    ['browserTabs:w::c', JSON.stringify([{ id: 'w::c', initialUrl: 'http://u:pw-1@a.test/' }, { id: 't1' }])],
    ['cove.desktopTabs', JSON.stringify([{ id: 'd', initialUrl: 'http://u:pw-1@a.test/' }])],
    ['browserTabs:ok', odd],
    ['browserTabs:broken', '{http://u:pw-1@a.test/'],
    ['draft', 'http://u:pw-1@a.test/ is what the person wrote']
  ])
  const storage = {
    get length() {
      return data.size
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v)
  }
  stripSavedAddresses(storage)
  expect(Object.fromEntries(data)).toEqual({
    'paneUrl:w::c': 'http://a.test/x',
    'browserTabs:w::c': JSON.stringify([{ id: 'w::c', initialUrl: 'http://a.test/' }, { id: 't1' }]),
    'cove.desktopTabs': JSON.stringify([{ id: 'd', initialUrl: 'http://a.test/' }]),
    'browserTabs:ok': odd,
    'browserTabs:broken': '{http://a.test/',
    draft: 'http://u:pw-1@a.test/ is what the person wrote'
  })
})
