/**
 * The one order of the answers on every card that asks for a yes or a no (2027-01-01, "allow should always be on
 * the right"): the no first, then the wider yeses ("Always allow", "Allow for 1 hour"), and the plain yes last, so
 * it stands on the right. The markup has this order too, so the Tab key follows the screen. A new card uses this
 * and has it right by itself. macOS's own dialogs: main/yes-no-dialog.ts.
 */
export function Answers({
  no,
  wider,
  yes,
  apart = true
}: {
  no: React.ReactNode
  /** A yes to more than this once, or a quieter extra. Never the last one. */
  wider?: React.ReactNode
  yes: React.ReactNode
  /** The no on the left edge, the yeses on the right one. */
  apart?: boolean
}): React.JSX.Element {
  return (
    <>
      {no}
      {apart && <span className="easy-guard-spacer" />}
      {wider}
      {yes}
    </>
  )
}
