/**
 * In-memory TTL cache with in-flight request deduplication.
 * Prevents duplicate concurrent upstream calls for the same cache key.
 */
export class TtlCache {
  constructor() {
    this.store = new Map();
    this.inFlight = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  has(key) {
    return this.get(key) !== null;
  }

  set(key, value, ttlMs) {
    const expiresAt = Date.now() + Math.max(0, Number(ttlMs) || 0);
    this.store.set(key, { value, expiresAt, storedAt: new Date().toISOString() });
    return value;
  }

  delete(key) {
    this.store.delete(key);
    this.inFlight.delete(key);
  }

  /**
   * Return cached value if present and unexpired; otherwise deduplicate
   * concurrent calls to `factory` for the same key and cache the resolved value.
   * Rejected promises are never cached.
   */
  async getOrCompute(key, ttlMs, factory) {
    const cached = this.get(key);
    if (cached !== null) return cached;

    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = Promise.resolve()
      .then(() => factory())
      .then((value) => {
        this.inFlight.delete(key);
        if (value !== undefined && value !== null) {
          this.set(key, value, ttlMs);
        }
        return value;
      })
      .catch((err) => {
        this.inFlight.delete(key);
        throw err;
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  clear() {
    this.store.clear();
    this.inFlight.clear();
  }

  size() {
    return this.store.size;
  }
}
