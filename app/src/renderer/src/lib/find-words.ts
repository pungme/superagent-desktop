import { namesIncognito } from './incognito-storage'

/**
 * The words last looked for: ⌘F and ⌘G go on with them in every page of the same project, and only there.
 * An incognito chat's are its own: its project's other chats never see them. Kept in memory. A pane's id begins with its project's ("project::chat::tab").
 */
const words = new Map<string, string>()
const projectOf = (paneId: string): string =>
  paneId.split('::').slice(0, namesIncognito(paneId) ? 2 : 1).join('::')

export const lastWords = (paneId: string): string => words.get(projectOf(paneId)) ?? ''

export function keepWords(paneId: string, text: string): void {
  if (text) words.set(projectOf(paneId), text)
  else words.delete(projectOf(paneId))
}
