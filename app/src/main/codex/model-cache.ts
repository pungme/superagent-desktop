/**
 * Codex's model line-up as its last session reported it (`model/list`). Codex has no way to
 * ask without a session, so the Conductor's `conductor_set_model` reads the latest one here.
 */
let last: { id: string; label: string; hint: string }[] | null = null

export function rememberCodexModels(models: { id: string; label: string; hint: string }[]): void {
  if (models.length) last = models.map((m) => ({ id: m.id, label: m.label, hint: m.hint }))
}

export function cachedCodexModels(): { id: string; label: string; hint: string }[] | null {
  return last
}
