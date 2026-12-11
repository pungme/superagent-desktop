import { describe, expect, it } from 'vitest'
import {
  describeForAgent,
  installRoutes,
  parseAwsIdentity,
  parseAwsVersion,
  parseAzAccount,
  parseAzSubscriptions,
  parseAzVersion,
  parseGcloudConfig,
  parseGcloudVersion,
  parseLines,
  safeScopeId,
  saysSignedOut
} from './cloud-cli'

describe('cloud cli parsers', () => {
  it('reads versions', () => {
    expect(parseAwsVersion('aws-cli/2.15.30 Python/3.11.8 Darwin/23.4.0 exe/arm64')).toBe('2.15.30')
    expect(parseGcloudVersion('Google Cloud SDK 467.0.0\nbq 2.1')).toBe('467.0.0')
    expect(parseAzVersion('{"azure-cli":"2.58.0","extensions":{}}')).toBe('2.58.0')
    expect(parseAwsVersion('nonsense')).toBeNull()
  })
  it('aws identity keeps account and name, drops the user id', () => {
    const r = parseAwsIdentity(
      '{"UserId":"AIDAXXXXSECRET","Account":"123456789012","Arn":"arn:aws:iam::123456789012:user/pung"}'
    )
    expect(r).toEqual({ account: '123456789012', who: 'pung' })
    expect(JSON.stringify(r)).not.toContain('AIDA')
    expect(
      parseAwsIdentity('{"Account":"1","Arn":"arn:aws:sts::1:assumed-role/Admin/me@x.com"}')?.who
    ).toBe('Admin/me@x.com')
    expect(parseAwsIdentity('')).toBeNull()
  })
  it('gcloud config', () => {
    expect(parseGcloudConfig('{"core":{"account":"a@b.com","project":"p-1"}}')).toEqual({
      account: 'a@b.com',
      project: 'p-1'
    })
    expect(parseGcloudConfig('{}')).toEqual({ account: null, project: null })
    expect(parseGcloudConfig('bad')).toEqual({ account: null, project: null })
  })
  it('az account never reads tenant or tokens', () => {
    const r = parseAzAccount(
      '{"id":"sub-1","name":"Prod","tenantId":"t","user":{"name":"a@b.com","type":"user"}}'
    )
    expect(r).toEqual({ user: 'a@b.com', sub: { id: 'sub-1', name: 'Prod', isDefault: true } })
    expect(parseAzAccount('{}')).toBeNull()
    expect(parseAzSubscriptions('[{"id":"s1","name":"A"},{"id":"s2"}]')).toEqual([
      { id: 's1', label: 'A' },
      { id: 's2', label: 's2' }
    ])
  })
  it('lines and safe ids', () => {
    expect(parseLines('default\r\nwork\n\n--bad\n')).toEqual([
      { id: 'default', label: 'default' },
      { id: 'work', label: 'work' }
    ])
    expect(safeScopeId('my-proj-123')).toBe(true)
    expect(safeScopeId('--evil')).toBe(false)
    expect(safeScopeId('a;rm -rf')).toBe(false)
    expect(safeScopeId('$(x)')).toBe(false)
  })
  it('signed-out detection', () => {
    expect(saysSignedOut("ERROR: Please run 'az login' to setup account.")).toBe(true)
    expect(
      saysSignedOut(
        'Unable to locate credentials. You can configure credentials by running "aws configure".'
      )
    ).toBe(true)
    expect(saysSignedOut('segfault')).toBe(false)
  })
  it('install routes per platform', () => {
    expect(installRoutes('aws', 'darwin', true).map((r) => r.kind)).toEqual(['brew', 'page'])
    expect(installRoutes('azure', 'darwin', false).map((r) => r.kind)).toEqual(['page'])
    expect(installRoutes('gcloud', 'win32', false)[0].command).toContain('winget')
    expect(installRoutes('gcloud', 'linux', true).map((r) => r.kind)).toEqual(['page'])
  })
  it('agent description has no secrets and handles every state', () => {
    const t = describeForAgent([
      {
        provider: 'aws',
        installed: true,
        version: '2',
        signedIn: true,
        account: '123',
        scope: 'default',
        scopeId: 'default'
      },
      {
        provider: 'gcloud',
        installed: true,
        version: '1',
        signedIn: false,
        account: null,
        scope: null,
        scopeId: null
      },
      {
        provider: 'azure',
        installed: false,
        version: null,
        signedIn: false,
        account: null,
        scope: null,
        scopeId: null
      }
    ])
    expect(t).toContain('AWS (aws): signed in as 123; profile default')
    expect(t).toContain('signed out')
    expect(t).toContain('Azure (az): not installed')
  })
})
