/** What the window and main say to each other when a project is connected to App Store Connect: never a key. */

/** The .p8 file main read and holds until Connect. */
export type AppleP8Result =
  { ok: true; id: string; file: string; keyId?: string } | { ok: false; error: string }

export interface AppleConnectInput {
  workspaceId: string
  /** `AppleP8Result.id` */
  file: string
  keyId: string
  /** Empty for an individual key. */
  issuerId: string
  /** Move the .p8 to the Trash once saved. */
  trash: boolean
}
export type AppleConnectResult =
  /** `note`: connected, but not all that was asked for was done (the file is still where it was). */
  | { ok: true; note?: string }
  | { ok: false; error: string; field?: 'file' | 'keyId' | 'issuerId' }

/** A key another project already uses. */
export interface AppleKeyOffer {
  id: string
  projects: string[]
}

/** What the form has to know first. */
export interface AppleKeysHere {
  offers: AppleKeyOffer[]
  /** The key this project uses now, which connecting replaces. */
  now?: {
    keyId: string
    /** Another project uses it too, so it stays there. Else it is deleted. */
    shared: boolean
  }
}
