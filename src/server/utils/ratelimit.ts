// Sliding-window limits kept in this process; enough for one server instance (see runbook for scaling).
const hits = new Map<string, number[]>()

export function allow(key: string, max: number, windowMs: number): { ok: boolean, retryAfter: number } {
  const now = Date.now()
  const recent = (hits.get(key) ?? []).filter(t => now - t < windowMs)
  if (recent.length >= max) {
    hits.set(key, recent)
    return { ok: false, retryAfter: Math.ceil((windowMs - (now - recent[0]!)) / 1000) }
  }
  recent.push(now)
  hits.set(key, recent)
  if (hits.size > 50_000) hits.clear()
  return { ok: true, retryAfter: 0 }
}

/** How many hits a key has in the window, without adding one. */
export function recent(key: string, windowMs: number): number {
  const now = Date.now()
  return (hits.get(key) ?? []).filter(t => now - t < windowMs).length
}

export function record(key: string): void {
  hits.set(key, [...(hits.get(key) ?? []), Date.now()])
}

export function resetLimits(): void {
  hits.clear()
}
