import { BUILTIN_APPS, type BuiltinAppId } from '../../../shared/strip-apps'
export function BuiltinAppIcon({
  id,
  size = 16,
  className
}: {
  id: BuiltinAppId
  size?: number
  className?: string
}): React.JSX.Element {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={BUILTIN_APPS.find((a) => a.id === id)!.path} />
    </svg>
  )
}
