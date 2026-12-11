/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS */
// Builds the Windows installer, signed when signing is set up, unsigned (and green) when not.
// No secret is ever printed. Setup steps: .superagent/windows-signing.md
//   1. Azure Trusted Signing: AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET (secrets) and
//      AZ_SIGN_ENDPOINT, AZ_SIGN_ACCOUNT, AZ_SIGN_PROFILE, AZ_SIGN_PUBLISHER (variables).
//   2. A .pfx: WIN_CSC_LINK (base64 of the file) and WIN_CSC_KEY_PASSWORD.
//   3. Neither: unsigned.
import { spawnSync } from 'child_process'

export function signingPlan(env) {
  const has = (k) => !!(env[k] && String(env[k]).trim())
  const azure = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZ_SIGN_ENDPOINT', 'AZ_SIGN_ACCOUNT', 'AZ_SIGN_PROFILE', 'AZ_SIGN_PUBLISHER']
  if (azure.every(has))
    return {
      mode: 'azure',
      args: [
        `-c.win.azureSignOptions.endpoint=${env.AZ_SIGN_ENDPOINT}`,
        `-c.win.azureSignOptions.codeSigningAccountName=${env.AZ_SIGN_ACCOUNT}`,
        `-c.win.azureSignOptions.certificateProfileName=${env.AZ_SIGN_PROFILE}`,
        `-c.win.azureSignOptions.publisherName=${env.AZ_SIGN_PUBLISHER}`
      ]
    }
  if (has('WIN_CSC_LINK') && has('WIN_CSC_KEY_PASSWORD')) return { mode: 'pfx', args: [] }
  return { mode: 'none', args: [] }
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('win-build.mjs')) {
  const plan = signingPlan(process.env)
  console.log(`win-build: signing = ${plan.mode}`)
  const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
  // Empty secrets (not set up) must read as absent, not as an empty certificate.
  if (plan.mode !== 'pfx') { delete env.WIN_CSC_LINK; delete env.WIN_CSC_KEY_PASSWORD }
  const r = spawnSync('npx', ['electron-builder', '--win', '--publish', 'never', ...plan.args], { stdio: 'inherit', env, shell: true })
  process.exit(r.status ?? 1)
}
