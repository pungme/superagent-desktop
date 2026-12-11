import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { chosenAwsProfile, cloudSummaryForAgent } from './cloud-cli'

/**
 * A short read-only tool: which cloud CLIs (aws, gcloud, az) are installed and
 * signed in on this Mac, as whom, and on which profile / project / subscription.
 * Only non-secret identity; the agent uses the CLIs themselves normally.
 */
export function registerCloudTools(server: McpServer): void {
  server.registerTool(
    'cloud_accounts',
    {
      description:
        'List the cloud CLIs on this Mac (AWS aws, Google Cloud gcloud, Azure az): installed or not, signed in or not, the account, and the active AWS profile / gcloud project / Azure subscription. Read-only and free of credentials. Use the CLIs themselves through Bash. Never print credentials, tokens or keys. Ask the user before anything destructive or costly (see the cloud rules).',
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async () => {
      const profile = chosenAwsProfile()
      const text =
        (await cloudSummaryForAgent()) +
        (profile
          ? `\nAWS: the user picked profile "${profile}" in Superagent; pass --profile ${profile}.`
          : '')
      return { content: [{ type: 'text' as const, text }] }
    }
  )
}
