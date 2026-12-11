import { describe, expect, it } from 'vitest'
import { signingPlan } from '../../scripts/win-build.mjs'

const azure = {
  AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's',
  AZ_SIGN_ENDPOINT: 'https://weu.codesigning.azure.net', AZ_SIGN_ACCOUNT: 'acc', AZ_SIGN_PROFILE: 'prof', AZ_SIGN_PUBLISHER: 'CN=Me'
}
describe('Windows signing plan', () => {
  it('is unsigned with nothing set, or with empty secrets', () => {
    expect(signingPlan({}).mode).toBe('none')
    expect(signingPlan({ WIN_CSC_LINK: '', WIN_CSC_KEY_PASSWORD: '' }).mode).toBe('none')
  })
  it('signs with a pfx when both its secrets are set', () => {
    expect(signingPlan({ WIN_CSC_LINK: 'abc', WIN_CSC_KEY_PASSWORD: 'pw' }).mode).toBe('pfx')
    expect(signingPlan({ WIN_CSC_LINK: 'abc' }).mode).toBe('none')
  })
  it('prefers Azure Trusted Signing, and only when all seven settings exist', () => {
    const p = signingPlan({ ...azure, WIN_CSC_LINK: 'abc', WIN_CSC_KEY_PASSWORD: 'pw' })
    expect(p.mode).toBe('azure')
    expect(p.args).toContain('-c.win.azureSignOptions.publisherName=CN=Me')
    expect(signingPlan({ ...azure, AZ_SIGN_PROFILE: '' }).mode).toBe('none')
  })
})
