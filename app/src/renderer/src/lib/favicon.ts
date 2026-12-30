/** A browser project's last seen favicon (a data: URI), kept for the next launch and other views. */
const key = (workspaceId: string): string => `favicon:${workspaceId}`

export function savedFavicon(workspaceId: string): string {
  return localStorage.getItem(key(workspaceId)) ?? ''
}

export function saveFavicon(workspaceId: string, dataUri: string): void {
  localStorage.setItem(key(workspaceId), dataUri)
}
