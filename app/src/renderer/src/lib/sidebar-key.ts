import { useEffect, useState } from 'react'
import { acceleratorLabel, DEFAULT_SIDEBAR_KEY } from '../../../shared/shortcuts'

/** The key that folds the sidebar on this Mac, live: a rebinding in Settings reaches every tooltip at once. */
export function useSidebarKey(): { key: string; label: string } {
  const [key, setKey] = useState(DEFAULT_SIDEBAR_KEY)
  useEffect(() => {
    void window.cove.sidebarKey?.().then(setKey)
    return window.cove.onSidebarKey?.(setKey)
  }, [])
  return { key, label: acceleratorLabel(key) }
}
