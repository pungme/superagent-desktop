/** Pictures a card's composer sent: images only, at most 6, each under ~11 MB of base64. */
export function cardImages(v: unknown): { mediaType: string; data: string }[] {
  if (!Array.isArray(v)) return []
  return v
    .filter(
      (x): x is { mediaType: string; data: string } =>
        !!x &&
        typeof x === 'object' &&
        typeof (x as { mediaType?: unknown }).mediaType === 'string' &&
        /^image\/(png|jpeg|gif|webp)$/.test((x as { mediaType: string }).mediaType) &&
        typeof (x as { data?: unknown }).data === 'string' &&
        (x as { data: string }).data.length > 0 &&
        (x as { data: string }).data.length < 11_500_000
    )
    .slice(0, 6)
    .map((x) => ({ mediaType: x.mediaType, data: x.data }))
}
