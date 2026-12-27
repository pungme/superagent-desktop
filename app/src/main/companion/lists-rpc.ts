import type { ListsMethod } from '../../shared/companion-protocol'
import type { RpcResult } from './rpc'

/**
 * Phone work package C. Lists and branches: tidy projects and chats from the phone (rows 6, 9, 28 to 31).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `ListsMethod` in
 * shared/companion-protocol.ts and a case below.
 *
 * `LISTS_LEVEL` is `WireMachine.packages.lists`: 0 = not told to the phone, which then shows nothing of it.
 * Raise it in the commit that makes the methods work, and once more for each later addition.
 */
export const LISTS_LEVEL: number = 0

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function listsRpc(method: string, params: unknown): Promise<RpcResult | null> {
  void params // read by the first method added here
  switch (method as ListsMethod) {
    default:
      return null
  }
}
