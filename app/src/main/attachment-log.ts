/**
 * Where the pictures a person sent were saved, handed on to whoever wants to show them again.
 * agent.ts reports each message's saved paths here; the Conductor (conductor-tools) keeps the
 * latest in Main's memory so an image-only message, or a reply that quotes one, still reaches the
 * agent as something to Read. No imports: agent.ts and conductor-tools both reach this without a cycle.
 */
type Sink = (chatId: string, text: string, paths: string[]) => void
let sink: Sink | null = null
export function setAttachmentSink(fn: Sink | null): void {
  sink = fn
}
export function noteAttachments(chatId: string, text: string, paths: string[]): void {
  if (!paths.length) return
  try {
    sink?.(chatId, text, paths)
  } catch {
    // a note that cannot be kept never stops a message
  }
}
