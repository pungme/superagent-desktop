/** What the running turn was asked, so a switch of agent in the middle of it can offer it again. */
export interface TurnSend {
  /** As the person wrote it, with the paths of its files. */
  text: string
  images: { mediaType: string; data: string }[]
  replyTo?: { role: 'user' | 'assistant'; text: string }
  /** Its pictures are not in this window (sent from the phone): it cannot be sent again whole. */
  partial?: boolean
}

/** The turn's messages as one, in the order they were sent; null when they cannot all go again. */
export function sendAgainOf(sends: TurnSend[]): Omit<TurnSend, 'partial'> | null {
  if (!sends.length || sends.some((s) => s.partial)) return null
  if (sends.length === 1) return { text: sends[0].text, images: sends[0].images, replyTo: sends[0].replyTo }
  return {
    text: sends
      .map((s) => (s.replyTo ? `[About: “${s.replyTo.text.slice(0, 400)}”]\n${s.text}` : s.text))
      .filter(Boolean)
      .join('\n\n'),
    images: sends.flatMap((s) => s.images)
  }
}
