/** What a ClientConn needs of what carries its frames: the relay, or a direct socket. */
export interface PhoneLink {
  send(conn: string, data: string): void
  /** `flush`: let what was just sent (a `bye`) go out first. */
  closeConn(conn: string, flush?: boolean): void
  /** Bytes not yet taken by the network. */
  readonly bufferedAmount: number
  /** Frames waiting their turn because the relay takes only so many a second. Always 0 on a direct link. */
  readonly queued: number
  /** Direct only: this phone's `hello` was right, the limits on strangers no longer apply. */
  trust?(): void
}
