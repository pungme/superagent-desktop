declare module 'js-yaml' {
  export function loadAll(text: string, each: (doc: unknown) => void): void
}
