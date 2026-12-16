/** A box with its lid: the archive, in the sidebar's line weight. */
export function ArchiveGlyph({ size = 14 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="1.8" y="2.6" width="12.4" height="3.2" rx="0.8" />
      <path d="M3 5.8v6.4a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V5.8" />
      <path d="M6.4 8.6h3.2" />
    </svg>
  )
}
