import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { ArticleId, ArticleRecord } from '../../src/types.js'

/** In-memory KvTable test double with synchronous reads and durable-style writes. */
export class MemoryKvTable<K extends string, V> implements KvTable<K, V> {
  private readonly records = new Map<K, V>()

  get size(): number {
    return this.records.size
  }

  get(key: K): V | undefined {
    return this.records.get(key)
  }

  entries(): IterableIterator<[K, V]> {
    return new Map(this.records).entries()
  }

  keys(): IterableIterator<K> {
    return new Map(this.records).keys()
  }

  async put(key: K, value: V): Promise<void> {
    this.records.set(key, value)
  }

  async delete(key: K): Promise<boolean> {
    return this.records.delete(key)
  }

  async deleteMany(keys: readonly K[]): Promise<number> {
    let deleted = 0
    for (const key of keys) if (this.records.delete(key)) deleted++
    return deleted
  }

  async update(
    key: K,
    transform: (current: V) => V,
  ): Promise<V> {
    const current = this.records.get(key)
    if (current === undefined) throw new Error(`missing article '${key}'`)
    const next = transform(current)
    this.records.set(key, next)
    return next
  }
}

/** Article-typed specialization used by the existing repository fixtures. */
export class MemoryArticleTable extends MemoryKvTable<ArticleId, ArticleRecord> {}
