import type { OneChoice, OneResult } from '../../../main/conductor-bulk-flow'

/**
 * One agent's Delete, from its card (hover button or right-click). Main decides what it may do:
 * nothing in the way → it is hidden at once with an Undo toast (BulkDeleteLayer); commits not on
 * main → the choice sheet (merge & delete / keep branch / discard), drawn by BulkDeleteLayer from
 * `cove:delete-agent-choose`; anything else that needs a look → the usual confirmation card.
 */
export interface DeleteChoose {
  workspaceId: string
  chatId: string
  title: string
  ticket: number | null
  unmerged: number | null
  branch: string | null
  /**
   * The sheet is up at the click and main is still reading the folders: the title is the card's own,
   * the options wait (nothing is decided yet), and the real answer replaces or closes it.
   */
  checking?: boolean
}

export const DELETE_CLOSE = 'cove:delete-agent-close'
export const DELETE_CHOOSE = 'cove:delete-agent-choose'
export const DELETE_NOTE = 'cove:delete-agent-note'

export async function deleteAgent(
  workspaceId: string,
  chatId: string,
  title = ''
): Promise<OneResult> {
  // The sheet opens at once; what main has to read (every process's folder, git of the project and
  // of the agent's copy) arrives after and only fills it in or closes it. Never blocks the delete.
  window.dispatchEvent(
    new CustomEvent<DeleteChoose>(DELETE_CHOOSE, {
      detail: {
        workspaceId,
        chatId,
        title,
        ticket: null,
        unmerged: null,
        branch: null,
        checking: true
      }
    })
  )
  const r = await window.cove
    .conductorDeleteOne(workspaceId, chatId)
    .catch((): OneResult => ({ kind: 'failed', why: 'Something went wrong. Nothing was deleted.' }))
  if (r.kind !== 'choose')
    window.dispatchEvent(new CustomEvent<string>(DELETE_CLOSE, { detail: chatId }))
  if (r.kind === 'choose')
    window.dispatchEvent(
      new CustomEvent<DeleteChoose>(DELETE_CHOOSE, {
        detail: {
          workspaceId,
          chatId,
          title: r.title,
          ticket: r.ticket,
          unmerged: r.unmerged,
          branch: r.branch
        }
      })
    )
  else if (r.kind === 'failed' || r.kind === 'running')
    window.dispatchEvent(
      new CustomEvent<string>(DELETE_NOTE, {
        detail: r.kind === 'running' ? 'It is running: stop it first, then delete it.' : r.why
      })
    )
  return r
}

/** The person's answer in the choice sheet. */
export function deleteAgentAs(
  workspaceId: string,
  chatId: string,
  choice: OneChoice
): Promise<OneResult> {
  return window.cove.conductorDeleteOne(workspaceId, chatId, choice)
}

/** The tooltip, also the menu item's hint: why it is off, or what happens. */
export function deleteTip(running: boolean): string {
  return running
    ? 'Running now: stop it first, then it can be deleted'
    : 'Delete agent (you can undo for a few seconds)'
}
