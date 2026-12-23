/** What a ClientConn needs of what carries its frames: the relay, or a direct socket. */
export interface PhoneLink {
  send(conn: string, data: string): void
  /** `flush`: let what was just sent (a `bye`) go out first. */
  closeConn(conn: string, flush?: boolean): void
  /** Bytes not yet taken by the network. */
  readonly bufferedAmount: number
  /** Direct only: this phone's `hello` was right, the limits on strangers no longer apply. */
  trust?(): void
}
