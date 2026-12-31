import { describe, expect, it } from 'vitest'
import { appDataVerdict } from './user-app-guard'

const root = '/Users/x/Library/Application Support/SuperAgent/apps'
const own = `${root}/aaaaaaaaaaaa/files`
const other = `${root}/bbbbbbbbbbbb`
const mine = { root, own, cwd: own }
const chat = { root, cwd: '/Users/x/site' }
const sh = (command: string, at: typeof mine | typeof chat = chat): boolean =>
  appDataVerdict('Bash', { command }, at) !== null
const file = (tool: string, file_path: string, at: typeof mine | typeof chat = chat): boolean =>
  appDataVerdict(tool, { file_path }, at) !== null

describe('what is kept in an app is not read off the disk', () => {
  it('by a file tool', () => {
    expect(file('Read', `${other}/data.json`)).toBe(true)
    expect(file('Read', `${root.toUpperCase()}/bbbbbbbbbbbb/data.json`)).toBe(true)
    expect(file('Read', `${own}/../data.json`, mine)).toBe(true)
    expect(file('Read', '../data.json', mine)).toBe(true)
    expect(file('Edit', `${other}/files/index.html`, mine)).toBe(true)
    expect(appDataVerdict('Grep', { pattern: 'x', path: root }, chat)).not.toBeNull()
    expect(appDataVerdict('Glob', { pattern: `${root}/*/data.json` }, chat)).not.toBeNull()
  })
  it('by the shell', () => {
    expect(sh(`cat "${other}/data.json"`)).toBe(true)
    expect(sh('cat ~/Library/Application\\ Support/SuperAgent/apps/*/data.json')).toBe(true)
    expect(sh('cd ~/Library/"Application Support"/SuperAgent/apps && ls')).toBe(true)
    expect(sh('ls "$HOME/Library/Application Support/SuperAgent/apps"')).toBe(true)
    expect(sh('ls $D/SuperAgent/apps')).toBe(true)
    expect(sh('ls ~/Library/App*/SuperAgent/apps')).toBe(true)
    const above = { root, cwd: '/Users/x/Library/Application Support' }
    expect(sh('ls SuperAgent/apps', above)).toBe(true)
    expect(sh('cat ../data.json', mine)).toBe(true)
    expect(sh('cat ../inbox/cards.sealed', mine)).toBe(true)
    expect(sh('ls -la ../inbox', mine)).toBe(true)
    expect(sh(`cat ${own}/../data.json`, mine)).toBe(true)
    expect(sh('cat ../../bbbbbbbbbbbb/data.json', mine)).toBe(true)
  })
  it('and ordinary work goes on', () => {
    expect(file('Write', `${own}/index.html`, mine)).toBe(false)
    expect(file('Read', 'index.html', mine)).toBe(false)
    expect(sh(`cat > "${own}/index.html" <<'X'\n<h1>hi</h1>\nX`, mine)).toBe(false)
    expect(sh('ls -la && wc -c index.html', mine)).toBe(false)
    expect(sh('cat ../data.json')).toBe(false)
    expect(sh('ls apps/web')).toBe(false)
    expect(sh('ls ~/code/superagent/apps/web')).toBe(false)
    expect(sh('cd superagent/apps && npm test')).toBe(false)
    expect(sh('ls ~/code/SuperAgent/apps')).toBe(false)
    expect(sh('ls "$HOME/code/superagent/apps/web"')).toBe(false)
    expect(file('Read', '/Users/x/site/apps/web/data.json')).toBe(false)
    expect(appDataVerdict('Bash', {}, chat)).toBeNull()
  })
})
