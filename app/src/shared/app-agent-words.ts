/** The step an app's agent is on, from its last tool call as it is in the chat's log. */
export function stepWords(data: string | undefined): string {
  let d: { name?: string; detail?: string }
  try {
    d = JSON.parse(data ?? '{}')
  } catch {
    d = {}
  }
  const name = String(d.name ?? '').replace(/^mcp__[^_]+(?:-[^_]+)*__/, '')
  const file = String(d.detail ?? '').split(/[\\/]/).pop()?.trim() ?? ''
  if (name === 'apps_hand_in') return 'Putting its work into the app'
  if (name === 'apps_check') return 'Looking at what is in the app'
  const said = String(d.detail ?? '').trim()
  if (name === 'WebSearch') return said ? `Searching for “${said.length > 50 ? said.slice(0, 49).trimEnd() + '…' : said}”` : 'Searching the web'
  if (name === 'WebFetch' || name.startsWith('browser_')) {
    const site = /^https?:\/\/(?:www\.)?([^/\s:?#]{3,60})/i.exec(said)?.[1]
    return site ? `Reading ${site}` : 'Reading on the web'
  }
  if (name === 'Read') return file && file.length <= 40 ? `Reading ${file}` : 'Reading a file'
  if (name === 'Edit' || name === 'Write' || name === 'MultiEdit') return 'Changing the page'
  if (name === 'invoices_from_mail') return 'Looking through your mail'
  if (name === 'invoices_finish') return 'Making the table and the zip'
  if (name === 'invoices_draft') return 'Saving the draft in Mail'
  if (/^invoices_(open|look|press|download)$/.test(name) || name === 'sign_in') return 'Fetching from their sites'
  if (name.startsWith('mail_')) return 'Looking at your mail'
  return 'Working on it'
}
