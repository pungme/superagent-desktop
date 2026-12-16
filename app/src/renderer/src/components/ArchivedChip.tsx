import { ArchiveGlyph } from './ArchiveGlyph'
import './archived.css'

/**
 * In the toolbar of a chat opened from Archived: says so, and a click brings it back. Sending a
 * message brings it back too (main), so the chip is never the only way out.
 */
export function ArchivedChip({ chatId }: { chatId: string }): React.JSX.Element {
  return (
    <button
      className="archived-chip"
      data-testid="archived-chip"
      title="Archived: out of your lists. Click to put it back (a message you send does too)."
      onClick={() => void window.cove.chatArchive([chatId], false)}
    >
      <ArchiveGlyph size={12} />
      <span className="archived-chip-on">Archived</span>
      <span className="archived-chip-hover">Unarchive</span>
    </button>
  )
}
