import type { Card } from '../store'

/**
 * The to-dos of the phone's Today screen, which asks for them every 15 seconds while it is open.
 *
 * It used to be every open card of every board, whole: 808 cards and 1.2 MB on 2026-12-28, more
 * than the relay and the iPhone take in one message, so the link dropped, the phone asked again, and
 * so on. Its list shows a title, the project and the chat; nothing there opens a card. So the text
 * stays here (empty, not left out: shipped apps need every field), and of a long board the first
 * ones go, followed by a line that says how many more there are.
 */
export const PER_BOARD = 40
/** All boards together: with very many boards each shows fewer. */
export const ALL_BOARDS = 500
const TITLE_MAX = 200
/** What the line that counts the rest has for an id. It is no card. */
const MORE = 'more:'
export const isMoreLine = (id: string): boolean => id.startsWith(MORE)
export const MORE_LINE_WORDS =
  'This line only counts the to-dos not shown here. They are in the project’s own Todo list.'

/** Which of a long board go: what is being worked on, then what is to do, then what waits for a test. */
const RANK: Record<string, number> = { doing: 0, todo: 1, testing: 2 }

export function todayCards(open: readonly Card[]): Card[] {
  const boards = new Map<string, Card[]>()
  for (const c of open) {
    const b = boards.get(c.workspaceId)
    if (b) b.push(c)
    else boards.set(c.workspaceId, [c])
  }
  let per = PER_BOARD
  const all = [...boards.values()]
  while (per > 1 && all.reduce((n, b) => n + Math.min(b.length, per), 0) > ALL_BOARDS) per--
  return all.flatMap((board) => {
    const kept =
      board.length <= per
        ? board
        : board
            .map((c, at) => ({ c, at }))
            .sort((a, b) => (RANK[a.c.status] ?? 1) - (RANK[b.c.status] ?? 1) || a.at - b.at)
            .slice(0, per)
            .sort((a, b) => a.at - b.at)
            .map(({ c }) => c)
    const rows = kept.map((c) => ({
      ...c,
      title: c.title.length > TITLE_MAX ? `${c.title.slice(0, TITLE_MAX - 1)}…` : c.title,
      body: '',
      images: [],
      tags: []
    }))
    const left = board.length - kept.length
    if (left > 0)
      rows.push({
        ...rows[rows.length - 1],
        id: `${MORE}${board[0].workspaceId}`,
        title: `${left.toLocaleString('en-US')} more, ${board.length.toLocaleString('en-US')} in all: see this project’s Todo list`,
        status: 'todo',
        chatId: null,
        branch: null
      })
    return rows
  })
}
