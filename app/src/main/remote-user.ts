export interface RemoteUserMessage {
  id: string
  text: string
  from: 'ios'
  imageCount: number
  /** Sent by Superagent itself, not the person: the window draws it as a notice. */
  source?: 'superagent'
}

/** The live renderer event must identify the same logged message whose thumbnails it fetches. */
export function remoteUserMessage(
  id: string,
  text: string,
  imageCount: number,
  source?: 'superagent'
): RemoteUserMessage {
  return { id, text, from: 'ios', imageCount, ...(source ? { source } : {}) }
}
