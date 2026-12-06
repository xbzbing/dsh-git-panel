/** Bounded immutable-show reads shared by selection and transient previews. */
export const COMMIT_SHOW_CONCURRENCY = 3
export const COMMIT_PREVIEW_CONCURRENCY = 2
export const COMMIT_PREVIEW_QUEUE_LIMIT = 8
export const COMMIT_SHOW_CACHE_LIMIT = 50

export type ShowPriority = 'selection' | 'preview'
interface Consumer<T> {
  priority: ShowPriority
  resolve: (value: T | null) => void
  signal?: AbortSignal
  abort?: () => void
}
interface Entry<T> {
  hash: string
  state: 'queued' | 'active'
  lane: ShowPriority
  controller: AbortController
  consumers: Set<Consumer<T>>
}

/** An active read keeps its startup lane until settlement, even if a selection
 * joins or leaves it. Consumer cancellation never aborts somebody else's show;
 * disposal belongs to the entire checkout/effect lifetime and may abort it. */
export class CommitShowReader<T> {
  private readonly entries = new Map<string, Entry<T>>()
  private readonly cache = new Map<string, T>()
  private active = 0
  private activePreviews = 0
  private disposed = false

  constructor(private readonly load: (hash: string, signal: AbortSignal) => Promise<T | null>) {}

  /** Read without starting RPC; every cache hit also refreshes LRU recency. */
  peek(hash: string): T | undefined {
    const value = this.cache.get(hash)
    if (value !== undefined) { this.cache.delete(hash); this.cache.set(hash, value) }
    return value
  }

  read(hash: string, priority: ShowPriority, signal?: AbortSignal): Promise<T | null> {
    if (this.disposed || signal?.aborted === true) return Promise.resolve(null)
    const cached = this.peek(hash)
    if (cached !== undefined) return Promise.resolve(cached)
    let entry = this.entries.get(hash)
    if (entry === undefined) {
      entry = { hash, state: 'queued', lane: priority, controller: new AbortController(), consumers: new Set() }
      this.entries.set(hash, entry)
    } else if (entry.state === 'queued') {
      this.entries.delete(hash)
      this.entries.set(hash, entry)
    }
    const current = entry
    const promise = new Promise<T | null>((resolve) => {
      const consumer: Consumer<T> = { priority, resolve, ...(signal === undefined ? {} : { signal }) }
      current.consumers.add(consumer)
      if (signal !== undefined) {
        consumer.abort = () => {
          this.finishConsumer(current, consumer, null)
          if (current.state === 'queued' && current.consumers.size === 0) this.entries.delete(hash)
          this.trimPreviews()
        }
        signal.addEventListener('abort', consumer.abort, { once: true })
      }
    })
    // Only the newest queued selection represents a live intent. If an older
    // entry has preview consumers, keep them under the preview queue budget.
    if (priority === 'selection') {
      for (const old of this.entries.values()) {
        if (old === current || old.state !== 'queued') continue
        for (const consumer of [...old.consumers]) if (consumer.priority === 'selection') this.finishConsumer(old, consumer, null)
        if (old.consumers.size === 0) this.entries.delete(old.hash)
      }
    }
    this.trimPreviews()
    this.pump()
    return promise
  }

  cancelPreviews(): void {
    for (const entry of this.entries.values()) {
      for (const consumer of [...entry.consumers]) if (consumer.priority === 'preview') this.finishConsumer(entry, consumer, null)
      if (entry.state === 'queued' && entry.consumers.size === 0) this.entries.delete(entry.hash)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const entries = [...this.entries.values()]
    this.entries.clear()
    this.cache.clear()
    for (const entry of entries) {
      for (const consumer of [...entry.consumers]) this.finishConsumer(entry, consumer, null)
      entry.controller.abort()
    }
  }

  private isSelection(entry: Entry<T>): boolean {
    return [...entry.consumers].some((consumer) => consumer.priority === 'selection')
  }

  private finishConsumer(entry: Entry<T>, consumer: Consumer<T>, value: T | null): void {
    if (!entry.consumers.delete(consumer)) return
    if (consumer.abort !== undefined) consumer.signal?.removeEventListener('abort', consumer.abort)
    consumer.resolve(value)
  }

  private discard(entry: Entry<T>): void {
    this.entries.delete(entry.hash)
    for (const consumer of [...entry.consumers]) this.finishConsumer(entry, consumer, null)
  }

  private trimPreviews(): void {
    const previews = [...this.entries.values()].filter((entry) => entry.state === 'queued' && !this.isSelection(entry))
    for (const old of previews.slice(0, Math.max(0, previews.length - COMMIT_PREVIEW_QUEUE_LIMIT))) this.discard(old)
  }

  private pump(): void {
    while (!this.disposed && this.active < COMMIT_SHOW_CONCURRENCY) {
      const queued = [...this.entries.values()].filter((entry) => entry.state === 'queued')
      const selection = queued.find((entry) => this.isSelection(entry))
      const entry = selection ?? (this.activePreviews < COMMIT_PREVIEW_CONCURRENCY ? queued[0] : undefined)
      if (entry === undefined) return
      entry.state = 'active'
      entry.lane = selection === undefined ? 'preview' : 'selection'
      this.active += 1
      if (entry.lane === 'preview') this.activePreviews += 1
      try {
        void this.load(entry.hash, entry.controller.signal).then(
          (value) => this.finish(entry, value),
          () => this.finish(entry, null),
        )
      } catch { this.finish(entry, null) }
    }
  }

  private finish(entry: Entry<T>, value: T | null): void {
    this.active -= 1
    if (entry.lane === 'preview') this.activePreviews -= 1
    if (this.entries.get(entry.hash) === entry) this.entries.delete(entry.hash)
    if (!this.disposed && value !== null) {
      this.cache.set(entry.hash, value)
      while (this.cache.size > COMMIT_SHOW_CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!)
    }
    for (const consumer of [...entry.consumers]) this.finishConsumer(entry, consumer, this.disposed ? null : value)
    this.pump()
  }
}
