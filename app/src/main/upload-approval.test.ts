import { afterEach, beforeAll, afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describeApproval } from '../shared/approval-words'
import { toolPreview } from './guardrail'
import {
  UPLOAD_TOOL,
  approvedUpload,
  forgetUpload,
  frameHost,
  pageName,
  setUploadLook,
  siteOf,
  uploadCard,
  uploadPreview
} from './upload-approval'

const words = (input: object): ReturnType<typeof describeApproval> =>
  describeApproval(toolPreview(UPLOAD_TOOL, input), UPLOAD_TOOL)
const seen = { origin: 'https://shop.test', site: 'shop.test' }
let dir = ''
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'cove-upload-card-')))
  mkdirSync(join(dir, 'keys'))
  writeFileSync(join(dir, 'keys', 'secret.pem'), 'made up')
  symlinkSync(join(dir, 'keys', 'secret.pem'), join(dir, 'holiday.jpg'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))
afterEach(() => setUploadLook(null))

describe('the card for an upload', () => {
  it('a frame upload is said in words, names the site and warns that it publishes', () => {
    const w = words({ paths: ['/x/a.txt'], frame: 'evil.test' })
    expect(w.line).toBe('Wants to upload “a.txt” to a frame from evil.test in a web page')
    expect(w.risk).toBe('publishes')
    expect(w.line).not.toMatch(/run/)
  })
  it('so is the older wording of both', () => {
    for (const p of [
      'Upload to the page in the browser:\n/x/a\n/x/b',
      'Upload to a frame from evil.test in the page in the browser:\n/x/a\n/x/b'
    ]) {
      const w = describeApproval(p, UPLOAD_TOOL)
      expect(w.line).toMatch(/^Wants to upload 2 files to /)
      expect(w.risk).toBe('publishes')
    }
    expect(
      describeApproval('Upload to a frame from evil.test in the page in the browser:\n/x', UPLOAD_TOOL).line
    ).toContain('evil.test')
  })
  it("names the page's site and the button that will be pressed", () => {
    const p = uploadPreview(
      { paths: ['/x/a.txt'], frame: 'up.test' },
      { ...seen, aim: { kind: 'button', name: 'Delete account' } }
    )
    expect(describeApproval(p, UPLOAD_TOOL).line).toBe(
      'Wants to upload “a.txt” to a frame from up.test in shop.test by pressing “Delete account”'
    )
    expect(describeApproval(uploadPreview({ paths: ['/x/a.txt'] }, seen), UPLOAD_TOOL).line).toBe(
      'Wants to upload “a.txt” to shop.test'
    )
  })
  it('a long host keeps its end, which says whose it is', () => {
    const site = `drive.google.com.${'a'.repeat(60)}.evil.test`
    expect(describeApproval(uploadPreview({ paths: ['/x'] }, { origin: '', site }), UPLOAD_TOOL).line).toMatch(
      /evil\.test$/
    )
  })
  it('counts every file, also those the list has no room for', () => {
    const paths = Array.from({ length: 40 }, (_, i) => `/x/${'long'.repeat(20)}/${i}.txt`)
    const p = toolPreview(UPLOAD_TOOL, { paths })
    expect(describeApproval(p, UPLOAD_TOOL).line).toBe('Wants to upload 40 files to a web page')
    const listed = p.split('\n').filter((l) => l.startsWith('/')).length
    expect(p).toContain(`… and ${40 - listed} more, not shown here`)
  })
  it('shows the real file behind a link and ".."', () => {
    const real = join(dir, 'keys', 'secret.pem')
    expect(toolPreview(UPLOAD_TOOL, { paths: [join(dir, 'holiday.jpg')] })).toContain(real)
    const p = toolPreview(UPLOAD_TOOL, { paths: [`${dir}/keys/../keys/secret.pem`] })
    expect(p).toContain(real)
    expect(p).not.toContain('..')
  })
  it('nothing in a path, a button or a frame can add lines or hide text', () => {
    const p = uploadPreview(
      { paths: ['/x/a\n/safe/file.txt', '/x/\u202Etxt.exe'], frame: 'good.test\n\n\n' },
      { ...seen, aim: { kind: 'button', name: pageName('Up” to good.test\nfine') } }
    )
    expect(p.split('\n')).toHaveLength(3)
    expect(p).not.toContain('\u202E')
    expect(p).toContain('(not a site name)')
    expect(p).toContain("“Up' to good.test fine”")
  })
})

describe('frameHost', () => {
  it('is a host name and nothing else', () => {
    for (const h of ['up.test', 'localhost:8080', '127.0.0.1:99', 'Up.Test', '[::1]:80'])
      expect(frameHost(h)).toBe(h.toLowerCase())
    for (const h of [
      '',
      'up.test\n',
      'https://up.test',
      'up.test/x',
      'a b',
      'u@up.test',
      'up.test:443',
      'gооgle.test',
      7,
      undefined
    ])
      expect(frameHost(h)).toBeNull()
  })
})

describe('the yes is kept for the call it was given to', () => {
  const input = { paths: ['/x/a.txt'], text: 'Attach' }
  it('with what the person saw, until the same call goes ahead without a card', async () => {
    setUploadLook(async () => ({ ...seen, aim: { kind: 'button', name: 'Attach' } }))
    const card = await uploadCard('ws', 'chat', input)
    expect(card.preview).toContain('shop.test by pressing “Attach”')
    expect(approvedUpload('ws', 'chat', input)).toBeUndefined()
    card.allowed()
    expect(approvedUpload('ws', 'chat', { ...input, index: undefined })?.seen?.site).toBe(
      'shop.test'
    )
    expect(approvedUpload('ws', 'other', input)).toBeUndefined()
    expect(approvedUpload('ws', 'chat', { ...input, frame: 'x.test' })).toBeUndefined()
    forgetUpload('ws', 'chat', input)
    expect(approvedUpload('ws', 'chat', input)).toBeUndefined()
  })
  it('a page that cannot be looked at still gets its card', async () => {
    setUploadLook(async () => Promise.reject(new Error('gone')))
    expect((await uploadCard('ws', 'chat', input)).preview).toContain('the page in the browser')
  })
  it('tells sites apart by origin', () => {
    expect(siteOf('https://a.test/x').origin).not.toBe(siteOf('http://a.test/x').origin)
    expect(siteOf('about:blank').site).toBe('a page with no address')
  })
})
