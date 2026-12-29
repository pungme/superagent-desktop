/** Membership changes navigation only. It never deletes a tool's or app's data. */
export const BUILTIN_APPS = [
  {
    id: 'files',
    name: 'Files',
    line: 'Browse and open files in your project',
    path: 'M1.5 4V3a1 1 0 0 1 1-1H6l1.5 2h6a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z'
  },
  {
    id: 'board',
    name: 'Todo',
    line: 'Keep track of work in each project',
    path: 'm2 4 1 1 2-2M7 4h7M2 9l1 1 2-2M7 9h7M7 14h7'
  },
  {
    id: 'term',
    name: 'Terminal',
    line: 'Run commands in your project',
    path: 'M2 3h12v10H2zM4 6l2 2-2 2M8 10h3'
  },
  {
    id: 'browser',
    name: 'Browser',
    line: 'Browse the web beside your conversation',
    path: 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0ZM2 8h12M8 2c-4 4-4 8 0 12M8 2c4 4 4 8 0 12'
  },
  {
    id: 'contacts',
    name: 'Contacts',
    line: 'Keep people and follow-ups together in each project',
    path: 'M10 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM3 14v-2a5 5 0 0 1 10 0v2'
  },
  {
    id: 'builds',
    name: 'Builds',
    line: 'See releases in projects that ship builds',
    path: 'm8 1 6 3v8l-6 3-6-3V4zM2 4l6 3 6-3M8 7v8'
  }
] as const
export type BuiltinAppId = (typeof BUILTIN_APPS)[number]['id']
export interface StripApps {
  builtins: string[]
  removed: string[]
}
export const STRIP_APPS_KEY = 'cove.stripApps.v1'
export function readStripApps(
  raw: string | null,
  existing: boolean,
  buildsHidden = false
): StripApps {
  if (raw) {
    try {
      const p = JSON.parse(raw)
      if (Array.isArray(p.builtins) && Array.isArray(p.removed))
        return {
          builtins: p.builtins.filter((id: unknown) => BUILTIN_APPS.some((b) => b.id === id)),
          removed: p.removed.filter((id: unknown) => typeof id === 'string')
        }
    } catch {
      /* Recover the prior install's defaults. */
    }
  }
  return {
    builtins: existing
      ? BUILTIN_APPS.filter((b) => b.id !== 'builds' || !buildsHidden).map((b) => b.id)
      : [],
    removed: []
  }
}
export function withApp(s: StripApps, id: string, added: boolean, builtin: boolean): StripApps {
  return builtin
    ? {
        ...s,
        builtins: added ? [...new Set([...s.builtins, id])] : s.builtins.filter((x) => x !== id)
      }
    : {
        ...s,
        removed: added ? s.removed.filter((x) => x !== id) : [...new Set([...s.removed, id])]
      }
}

/** Both surfaces keep personal apps first, then tools in their familiar canonical order.
 * Removing and adding an app again restores its place rather than shuffling either surface. */
export function orderedApps<T extends { id: string }>(
  membership: StripApps,
  apps: readonly T[]
): ({ kind: 'own'; app: T } | { kind: 'builtin'; app: (typeof BUILTIN_APPS)[number] })[] {
  return [
    ...apps
      .filter((a) => !membership.removed.includes(a.id))
      .map((app) => ({ kind: 'own' as const, app })),
    ...BUILTIN_APPS.filter((a) => membership.builtins.includes(a.id)).map((app) => ({
      kind: 'builtin' as const,
      app
    }))
  ]
}
