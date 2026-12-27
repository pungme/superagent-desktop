import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { MAX_TEXT, blankNames, searchLibrary, type LibraryPrompt } from '../shared/prompt-library'
import { addPrompts, listPrompts } from './prompt-library'

/**
 * Agent tools for Superagent's prompt library (main/prompt-library.ts): list/search saved
 * prompts and add one or many named prompts at once. All validation, deduplication, persistence
 * and change broadcasts (window + phone sync) go through main/prompt-library.ts. Saved prompts
 * are only stored for the person to insert later; nothing is ever sent or executed automatically.
 */

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean }
const said = (text: string, isError = false): Result => ({
  ...(isError ? { isError } : {}),
  content: [{ type: 'text', text }]
})

export const MAX_PROMPT_ADD_BATCH = 100
const MAX_LIST_RETURN = 200
const MAX_TEXT_BUDGET = 60_000
const PREVIEW_CHARS = 160

function formatPromptSummary(p: LibraryPrompt): string {
  const blanks = blankNames(p.text)
  const meta = [
    p.example ? 'example' : '',
    blanks.length ? `blanks: ${blanks.map((b) => `[${b}]`).join(', ')}` : '',
    `${p.text.length.toLocaleString('en-US')} chars`
  ]
    .filter(Boolean)
    .join('  ·  ')
  return `${p.id}  ·  ${p.name}  ·  ${meta}`
}

function previewLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1).trimEnd()}…` : flat
}

export function registerPromptLibraryTools(server: McpServer): void {
  server.registerTool(
    'app_prompts',
    {
      description:
        "List or search reusable prompts in Superagent's prompt library (shared across every project and synced to the phone), each with its id, name, blanks and a preview. Pass query to filter by words in the name or text, or include_text: true to include the full prompt text. Call this first when checking what is already saved.",
      inputSchema: {
        query: z.string().max(200).optional(),
        include_text: z.boolean().optional()
      }
    },
    async ({ query, include_text }) => {
      const all = listPrompts()
      const q = query?.trim() ?? ''
      const matches = q ? searchLibrary(all, q) : all
      if (!matches.length) {
        return said(q ? `No prompts match "${q}".` : 'The prompt library is empty.')
      }

      const shown = matches.slice(0, MAX_LIST_RETURN)
      const lines: string[] = [
        q
          ? `${matches.length} prompt${matches.length === 1 ? '' : 's'} matching "${q}" (${all.length} total in library):`
          : `${all.length} prompt${all.length === 1 ? '' : 's'} in the prompt library:`
      ]

      let budget = MAX_TEXT_BUDGET
      for (const p of shown) {
        lines.push(formatPromptSummary(p))
        if (include_text) {
          if (budget <= 0) {
            lines.push(`    (text omitted: output limit reached; filter with query to read it)`)
          } else if (p.text.length <= budget) {
            lines.push(`    ${p.text.replace(/\n/g, '\n    ')}`)
            budget -= p.text.length
          } else {
            const cut = p.text.slice(0, budget)
            lines.push(
              `    ${cut.replace(/\n/g, '\n    ')}\n    …(truncated at ${budget.toLocaleString('en-US')} of ${p.text.length.toLocaleString('en-US')} chars)`
            )
            budget = 0
          }
        } else {
          lines.push(`    ${previewLine(p.text)}`)
        }
      }
      if (matches.length > shown.length) {
        lines.push(`…and ${matches.length - shown.length} more (pass query to narrow down).`)
      }
      return said(lines.join('\n'))
    }
  )

  server.registerTool(
    'app_prompts_add',
    {
      description:
        "Add one or many named reusable prompts (up to 100 in one call) to Superagent's prompt library (shared across every project and synced to the phone). Preserves all existing prompts and skips duplicates whose text is already saved (safe to retry). Prompts are only stored for the person to insert later — they are never sent or executed automatically. Keep placeholders in square brackets like [subject].",
      inputSchema: {
        prompts: z
          .array(
            z.object({
              name: z.string().max(2000).optional(),
              // Over MAX_TEXT is validated by promptProblem so the error stays clear.
              text: z.string().max(MAX_TEXT * 2)
            })
          )
          .min(1)
          .max(MAX_PROMPT_ADD_BATCH)
      }
    },
    async ({ prompts }) => {
      const r = addPrompts(prompts.map((p) => ({ name: p.name ?? '', text: p.text })))
      if (!r.ok) return said(r.error, true)

      const addedCount = r.added.length
      const existedCount = r.existed.length
      const header =
        addedCount > 0
          ? `Added ${addedCount} prompt${addedCount === 1 ? '' : 's'} to the prompt library` +
            `${existedCount ? ` (${existedCount} already existed and kept as-is)` : ''}` +
            `. Saved for later; nothing was sent or run. Total in library: ${r.list.length}.`
          : `No new prompts added — all ${existedCount} already exist in the prompt library (preserved as-is). Total in library: ${r.list.length}.`

      const rows = r.entries.map(({ prompt, existed }) =>
        existed
          ? `  = ${prompt.id}  ·  ${prompt.name} (already in library)`
          : `  + ${prompt.id}  ·  ${prompt.name}`
      )
      return said(`${header}\n${rows.join('\n')}`)
    }
  )
}
