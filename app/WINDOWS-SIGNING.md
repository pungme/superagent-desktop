# Getting rid of "Windows protected your PC" (code signing)

The Windows build is signed automatically as soon as the settings below exist in GitHub.
Without them it builds unsigned, exactly as today. Nothing here is bought or created for you,
and no key is ever printed (`app/scripts/win-build.mjs` only prints `signing = azure|pfx|none`).

SmartScreen: an **Azure Trusted Signing** certificate (Microsoft, about 10 USD/month) is trusted
by SmartScreen quickly. A plain `.pfx` (OV) certificate still shows the warning for the first
weeks until the app has reputation; only an EV certificate removes it on day one.

## Route 1: Azure Trusted Signing (recommended)

1. portal.azure.com → create a **Trusted Signing account** (Marketplace: "Trusted Signing"), pick a
   region. Note the account name.
2. Inside it: **Identity validation** → create one for the person or company (Microsoft checks ID,
   takes a few days). Then **Certificate profiles** → create a *Public Trust* profile. Note the
   profile name and the exact publisher name (the certificate subject, e.g. `CN=Jane Doe`).
3. Entra ID → App registrations → New registration (any name). Create a **client secret**. Note
   tenant ID, client (application) ID and the secret value.
4. On the Trusted Signing account → Access control (IAM) → add the role
   **Trusted Signing Certificate Profile Signer** for that app registration.
5. In GitHub (pungme/superagent-desktop → Settings → Secrets and variables → Actions):
   - Secrets: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`
   - Variables: `AZ_SIGN_ENDPOINT` (the region's endpoint, e.g. `https://weu.codesigning.azure.net`),
     `AZ_SIGN_ACCOUNT` (account name), `AZ_SIGN_PROFILE` (certificate profile name),
     `AZ_SIGN_PUBLISHER` (publisher name exactly as in the certificate)
6. Run the Windows workflow (Actions → Windows → Run workflow). The log line `win-build: signing = azure`
   confirms it. Right-click the downloaded SuperAgent-Setup.exe → Properties → Digital Signatures.

## Route 2: a .pfx certificate (fallback)

1. Buy a code-signing certificate (OV or EV) and export it as `.pfx` with a password.
2. Base64 it: PowerShell `[Convert]::ToBase64String([IO.File]::ReadAllBytes('cert.pfx'))`.
3. GitHub secrets: `WIN_CSC_LINK` (that base64 text) and `WIN_CSC_KEY_PASSWORD`.
4. Run the Windows workflow; the log says `signing = pfx`.

If both routes are set, Azure wins. Release builds (`release.yml`, Windows job) use the same settings.
