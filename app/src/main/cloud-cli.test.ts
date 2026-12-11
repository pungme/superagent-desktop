import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, shell: { openExternal: vi.fn() } }))
const kv = new Map<string, string>()
vi.mock('./store', () => ({
  kvGet: (k: string) => kv.get(k),
  kvSet: (k: string, v: string) => void kv.set(k, v),
  kvDel: (k: string) => void kv.delete(k)
}))
vi.mock('./claude-cli', () => ({ userShellPath: () => null }))

const posix = process.platform !== 'win32'
const shim = (dir: string, name: string, body: string): void => {
  const f = join(dir, name)
  writeFileSync(f, `#!/bin/sh\n${body}\n`)
  chmodSync(f, 0o755)
}

describe.skipIf(!posix)('cloud status with fake CLIs on PATH', () => {
  let signedIn = ''
  let signedOut = ''
  let none = ''
  beforeAll(() => {
    const root = mkdtempSync(join(tmpdir(), 'cloud-shims-'))
    signedIn = join(root, 'in')
    signedOut = join(root, 'out')
    none = join(root, 'none')
    for (const d of [signedIn, signedOut, none]) mkdirSync(d)
    shim(
      signedIn,
      'aws',
      `case "$1" in --version) echo "aws-cli/2.15.30 Python/3.11 Darwin/23";; sts) echo '{"UserId":"AIDASECRET","Account":"123456789012","Arn":"arn:aws:iam::123456789012:user/pung"}';; configure) printf 'default\\nwork\\n';; esac`
    )
    shim(
      signedIn,
      'gcloud',
      `case "$1" in --version) echo "Google Cloud SDK 467.0.0";; config) echo '{"core":{"account":"a@b.com","project":"proj-1"}}';; esac`
    )
    shim(
      signedIn,
      'az',
      `case "$1" in version) echo '{"azure-cli":"2.58.0"}';; account) echo '{"id":"sub-1","name":"Prod","user":{"name":"a@b.com"}}';; esac`
    )
    shim(
      signedOut,
      'aws',
      `case "$1" in --version) echo "aws-cli/2.15.30";; *) echo "Unable to locate credentials." >&2; exit 253;; esac`
    )
    shim(
      signedOut,
      'gcloud',
      `case "$1" in --version) echo "Google Cloud SDK 467.0.0";; config) echo '{}';; esac`
    )
    shim(
      signedOut,
      'az',
      `case "$1" in version) echo '{"azure-cli":"2.58.0"}';; *) echo "ERROR: Please run 'az login' to setup account." >&2; exit 1;; esac`
    )
  })
  const withPath = async (dir: string): Promise<import('../shared/cloud-cli').CloudState[]> => {
    const old = process.env.PATH
    process.env.PATH = `${dir}:/usr/bin:/bin`
    try {
      const { cloudStatus } = await import('./cloud-cli')
      return await cloudStatus()
    } finally {
      process.env.PATH = old
    }
  }
  it('signed in', async () => {
    const [aws, gc, az] = await withPath(signedIn)
    expect(aws).toMatchObject({
      installed: true,
      signedIn: true,
      account: 'pung · 123456789012',
      scope: 'default'
    })
    expect(gc).toMatchObject({
      signedIn: true,
      account: 'a@b.com',
      scope: 'proj-1',
      version: '467.0.0'
    })
    expect(az).toMatchObject({
      signedIn: true,
      account: 'a@b.com',
      scope: 'Prod',
      scopeId: 'sub-1'
    })
    expect(JSON.stringify([aws, gc, az])).not.toContain('AIDA')
  })
  it('signed out', async () => {
    const [aws, gc, az] = await withPath(signedOut)
    for (const s of [aws, gc, az]) expect(s).toMatchObject({ installed: true, signedIn: false })
    expect(aws.issue).toBeUndefined()
    expect(az.issue).toBeUndefined()
  })
  it('missing', async () => {
    const all = await withPath(none)
    for (const s of all) expect(s.installed).toBe(false)
  })
  it('choices and switching reject unsafe names', async () => {
    const { cloudSwitch, chosenAwsProfile } = await import('./cloud-cli')
    expect((await cloudSwitch('gcloud', '--evil')).ok).toBe(false)
    expect((await cloudSwitch('aws', 'work')).ok).toBe(true)
    expect(chosenAwsProfile()).toBe('work')
  })
})
