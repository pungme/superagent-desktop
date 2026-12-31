import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { passagesFor, pieces, wordsFor } from './lookup'

const root = mkdtempSync(join(tmpdir(), 'inbox-look-'))
const shop = join(root, 'shop')
const put = (f: string, t: string): void => {
  mkdirSync(join(root, f, '..'), { recursive: true })
  writeFileSync(join(root, f), t)
}
put('outside.md', 'Norway shipping outside of the project')
put('shop/docs/shipping.md', '# Shipping\n\nWe ship to Norway since May 2025.\n\n# Returns\n\nThirty days.')
put('shop/.env', 'NORWAY_SHIPPING=key')
put('shop/secrets.md', 'Norway shipping secret')
put('shop/notes.md', 'Norway shipping: api_key = abc123')
put('shop/keys.txt', `Norway shipping sk-${'a'.repeat(30)}`)
put('shop/ignored.md', 'Norway shipping ignored')
put('shop/node_modules/x/readme.md', 'Norway shipping module')
put('shop/.gitignore', 'ignored.md\nnode_modules\n')
symlinkSync(join(root, 'outside.md'), join(shop, 'link.md'))
symlinkSync(root, join(shop, 'up'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('looking a fact up', () => {
  const look = async (): Promise<string[]> => (await passagesFor('Do you ship to Norway?', ['norway', 'shipping'], [{ name: 'Shop', path: shop }])).map((p) => p.file)
  it('without git: only the project’s own text, no key, no link out of it', async () => {
    const files = await look()
    expect(files[0]).toBe(join('docs', 'shipping.md'))
    expect(files.filter((f) => f !== 'ignored.md')).toEqual([join('docs', 'shipping.md')])
  })
  it('with git: nothing ignored either', async () => {
    execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q', shop])
    expect(await look()).toEqual([join('docs', 'shipping.md')])
  })
  it('no words, no search; a missing folder is no answer', async () => {
    expect(await passagesFor('?', [], [{ name: 'Shop', path: shop }])).toEqual([])
    expect(await passagesFor('Norway shipping', [], [{ name: 'Gone', path: join(root, 'gone') }])).toEqual([])
  })
  it('cuts text at empty lines', () => {
    expect(pieces('a\n\nb')).toEqual(['a\nb'])
    expect(pieces(`${'x'.repeat(500)}\n\n${'y'.repeat(500)}`)).toHaveLength(2)
    expect(wordsFor('What is the price?', ['Preis'])).toEqual(['preis', 'price'])
  })
})
