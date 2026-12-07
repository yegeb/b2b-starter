/**
 * In-memory store of the shared catalog cache (#317). See
 * `src/lib/data/catalog-cache.ts` for what it holds and how it is keyed.
 *
 * - Bounded: the least recently used entries are dropped when the stored
 *   bodies exceed `maxBytes`, so no request pattern grows it without limit.
 * - Single flight: concurrent misses of one key share one load, so an expired
 *   entry sends one request to the API, not one per waiting page.
 * - Fresh for `freshMs`. After that a read waits for one load that replaces
 *   the entry, so no reader, and no page that Next.js regenerates and keeps,
 *   gets data older than `freshMs` while the API answers. When that load
 *   fails, the old entry is returned for at most `maxStaleMs` more, so a busy
 *   API does not break catalog pages.
 * - `invalidate()` drops every entry. A load that started before it does not
 *   store its result, so data read before a change never outlives the change.
 * - Each read parses the stored JSON again, so callers get their own objects.
 */
export type CatalogStoreOptions = {
  maxBytes: number
  freshMs: number
  maxStaleMs: number
  now?: () => number
}

type Entry = { body: string; storedAt: number }

export class CatalogStore {
  private readonly entries = new Map<string, Entry>()
  private readonly loads = new Map<string, Promise<string>>()
  private readonly now: () => number
  private bytes = 0
  private generation = 0

  constructor(private readonly options: CatalogStoreOptions) {
    this.now = options.now ?? Date.now
  }

  async read<T>(key: string, load: () => Promise<T>): Promise<T> {
    const entry = this.entries.get(key)

    if (entry) {
      // Map order is the recency order: move the entry to the end.
      this.entries.delete(key)
      this.entries.set(key, entry)

      const age = this.now() - entry.storedAt
      if (age < this.options.freshMs) {
        return JSON.parse(entry.body) as T
      }
      if (age < this.options.freshMs + this.options.maxStaleMs) {
        try {
          return JSON.parse(await this.load(key, load)) as T
        } catch {
          // The API failed: keep serving the old entry until it is too old.
          return JSON.parse(entry.body) as T
        }
      }
      this.remove(key)
    }

    return JSON.parse(await this.load(key, load)) as T
  }

  /** Drops every entry, and the results of loads that are still running. */
  invalidate(): void {
    this.generation++
    this.entries.clear()
    this.loads.clear()
    this.bytes = 0
  }

  get size(): { entries: number; bytes: number } {
    return { entries: this.entries.size, bytes: this.bytes }
  }

  private load<T>(key: string, load: () => Promise<T>): Promise<string> {
    const running = this.loads.get(key)
    if (running) {
      return running
    }

    const generation = this.generation
    const pending = (async () => {
      const body = JSON.stringify(await load())
      if (generation === this.generation) {
        this.store(key, body)
      }
      return body
    })()

    this.loads.set(key, pending)
    const forget = () => {
      if (this.loads.get(key) === pending) {
        this.loads.delete(key)
      }
    }
    pending.then(forget, forget)

    return pending
  }

  private store(key: string, body: string): void {
    this.remove(key)

    // One body may use at most a quarter of the store, so a single large
    // response cannot push out everything else.
    if (body.length > this.options.maxBytes / 4) {
      return
    }

    this.entries.set(key, { body, storedAt: this.now() })
    this.bytes += body.length

    for (const [oldest] of this.entries) {
      if (this.bytes <= this.options.maxBytes) {
        break
      }
      this.remove(oldest)
    }
  }

  private remove(key: string): void {
    const entry = this.entries.get(key)
    if (entry) {
      this.entries.delete(key)
      this.bytes -= entry.body.length
    }
  }
}
