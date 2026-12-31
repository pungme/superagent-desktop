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
  /** Own app and tool ids as the person arranged them. Absent until they move something, so an
   * untouched list follows the built-in order. Ids it holds are never pruned: a removed app, Builds
   * in a project that ships nothing or another workspace's app keeps its place. */
  order?: string[]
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
          removed: p.removed.filter((id: unknown) => typeof id === 'string'),
          ...(Array.isArray(p.order) && {
            order: p.order.filter((id: unknown) => typeof id === 'string')
          })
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

/** Every app and tool in its place, added or not. Without a saved order: own apps, then tools.
 * One the saved order does not know goes where new ones always did: an own app after the last own
 * app, a tool before the first tool that normally follows it. */
export function fullOrder(saved: readonly string[], appIds: readonly string[]): string[] {
  const order = [...new Set(saved)]
  const own = new Set(appIds)
  const tools: string[] = BUILTIN_APPS.map((b) => b.id)
  for (const id of appIds) {
    if (order.includes(id)) continue
    let last = order.length - 1
    while (last >= 0 && !own.has(order[last])) last--
    order.splice(last + 1, 0, id)
  }
  tools.forEach((id, rank) => {
    if (order.includes(id)) return
    let at = order.findIndex((x) => tools.indexOf(x) > rank)
    if (at < 0) {
      at = order.length
      while (at > 0 && !tools.includes(order[at - 1])) at--
      if (at === 0) at = order.length
    }
    order.splice(at, 0, id)
  })
  return order
}

/** The strip and the Agents page both read this, so they always agree. */
export function orderedApps<T extends { id: string }>(
  membership: StripApps,
  apps: readonly T[]
): ({ kind: 'own'; app: T } | { kind: 'builtin'; app: (typeof BUILTIN_APPS)[number] })[] {
  return fullOrder(
    membership.order ?? [],
    apps.map((a) => a.id)
  ).flatMap((id): ReturnType<typeof orderedApps<T>> => {
    const builtin = BUILTIN_APPS.find((b) => b.id === id)
    if (builtin)
      return membership.builtins.includes(id) ? [{ kind: 'builtin', app: builtin }] : []
    const app = apps.find((a) => a.id === id)
    return app && !membership.removed.includes(id) ? [{ kind: 'own', app }] : []
  })
}

/** Moves `id` to place `to` among the icons on screen (`shown`, in order). What is not on screen
 * stays where it was. The same object back when nothing moves. */
export function moveApp(
  s: StripApps,
  appIds: readonly string[],
  shown: readonly string[],
  id: string,
  to: number
): StripApps {
  const from = shown.indexOf(id)
  const target = Math.max(0, Math.min(shown.length - 1, to))
  if (from < 0 || target === from) return s
  const rest = shown.filter((x) => x !== id)
  const order = fullOrder(s.order ?? [], appIds).filter((x) => x !== id)
  const at = target < rest.length ? order.indexOf(rest[target]) : order.indexOf(rest.at(-1)!) + 1
  order.splice(at, 0, id)
  return { ...s, order }
}
