/** Ask to remove a project's Conductor, from anywhere: RemoveConductorLayer opens its sheet. */
export function askRemoveConductor(workspaceId: string): void {
  window.dispatchEvent(new CustomEvent('cove:remove-conductor', { detail: { workspaceId } }))
}
