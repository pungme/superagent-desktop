/**
 * How many bytes a phone's link cost the relay, by kind of frame, written to
 * the companion log about once a minute while anything moves. The relay's day
 * budget is spent in bytes; without this the log said a phone attached and left
 * and nothing about what it pulled.
 */
export class ByteTally {
  private bytes = new Map<string, number>()
  private count = new Map<string, number>()
  private last = 0

  constructor(
    private write: (line: string) => void,
    private now: () => number = Date.now,
    private everyMs = 60_000
  ) {
    this.last = now()
  }

  add(kind: string, size: number): void {
    this.bytes.set(kind, (this.bytes.get(kind) ?? 0) + size)
    this.count.set(kind, (this.count.get(kind) ?? 0) + 1)
    if (this.now() - this.last >= this.everyMs) this.flush()
  }

  flush(): void {
    if (this.bytes.size === 0) return
    const parts = [...this.bytes.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k} ${(n / 1000).toFixed(0)} KB in ${this.count.get(k)}`)
    const total = [...this.bytes.values()].reduce((a, b) => a + b, 0)
    this.write(`${(total / 1000).toFixed(0)} KB: ${parts.join(', ')}`)
    this.bytes.clear()
    this.count.clear()
    this.last = this.now()
  }
}
