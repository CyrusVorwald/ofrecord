import type { Answer } from "./compute.ts";

/**
 * The server's cache of readings (docs/api-surface.md, Insights; R2-1), as Linear's server keeps a
 * result with a time to live: the answer only, never the rows it counted, in the process that also
 * serves the API, so it is bounded by bytes and every entry by age.
 *
 * What keeps an entry true is its key (`index.ts`): the query, the reader's access, the build, and
 * for a reading at now the Project's newest event the reader sees, and the minute when the clock
 * alone changes the reading. That holds only while every write that changes a counted row emits an
 * event every reader sharing the key can see (ADR 0011); a Draft's fate does not yet, so Draft
 * outcomes are read afresh each minute. The time to live bounds what the key cannot see: a group's
 * name is read as it is now, so a rename shows late; a reader of their own Cases gains or loses
 * Cases through participation; an import's undo removes Records; and a purge planned for later may
 * remove rows an answer as of an instant counted.
 */

/** What the insights need of a cache: an entry by key, kept with its own age, under a byte bound. */
interface AnswerCache {
  get(key: string): Answer | undefined;
  set(key: string, answer: Answer, ttlMs: number): boolean;
  delete(key: string): boolean;
}

/**
 * A least-recently-used cache bounded by bytes, each entry with its own time to live, checked when
 * it is read. A `Map` keeps insertion order, so a read deletes and sets its key again to make it the
 * newest, and the first key is always the least recently used.
 */
export class ByteLru<K, V> {
  readonly #entries = new Map<K, { value: V; size: number; expires: number }>();
  readonly #maxBytes: number;
  readonly #sizeOf: (value: V) => number;
  readonly #now: () => number;
  #bytes = 0;

  /** `now` defaults to `performance.now()`, read at each call, so a clock change never moves expiry. */
  constructor(options: { maxBytes: number; sizeOf: (value: V) => number; now?: () => number }) {
    if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0)
      throw new TypeError("maxBytes must be a positive integer");
    this.#maxBytes = options.maxBytes;
    this.#sizeOf = options.sizeOf;
    this.#now = options.now ?? (() => performance.now());
  }

  get bytes(): number {
    return this.#bytes;
  }

  get size(): number {
    return this.#entries.size;
  }

  /** The value, made the most recently used; `undefined` once its time to live has passed. */
  get(key: K): V | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    if (this.#now() >= entry.expires) {
      this.delete(key);
      return undefined;
    }
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry.value;
  }

  /** Holds `value` for `ttlMs`; refuses one larger than the bound, dropping any older value. */
  set(key: K, value: V, ttlMs: number): boolean {
    if (!(ttlMs > 0 && Number.isFinite(ttlMs))) throw new TypeError("ttlMs must be positive");
    const size = this.#sizeOf(value);
    if (!Number.isSafeInteger(size) || size < 0) throw new TypeError("sizeOf must give bytes");
    this.delete(key);
    if (size > this.#maxBytes) return false;
    while (this.#bytes + size > this.#maxBytes && this.#entries.size > 0)
      this.delete(this.#entries.keys().next().value as K);
    this.#entries.set(key, { value, size, expires: this.#now() + ttlMs });
    this.#bytes += size;
    return true;
  }

  delete(key: K): boolean {
    const entry = this.#entries.get(key);
    if (!entry) return false;
    this.#entries.delete(key);
    this.#bytes -= entry.size;
    return true;
  }

  /** The keys, least recently used first, as they stand at the call; a key deleted since is skipped. */
  *keys(): Generator<K> {
    for (const key of [...this.#entries.keys()]) if (this.#entries.has(key)) yield key;
  }
}

/**
 * The bound: about 32 MiB of heap. An answer's size is its JSON's length, which undercounts the heap
 * it holds about 1.3 times for one with 2,000 points (59.5 MB of JSON held 76.2 MB of heap).
 */
export const CACHE_BYTES = 24 * 1024 * 1024;
/** How long an answer at now is kept, and one as of an instant. */
export const TTL_NOW_MS = 10 * 60_000;
export const TTL_AS_OF_MS = 60 * 60_000;

/** The size an answer is counted at: its JSON's length. */
export const answerSize = (answer: Answer) => JSON.stringify(answer).length;

const answers: AnswerCache = new ByteLru<string, Answer>({
  maxBytes: CACHE_BYTES,
  sizeOf: answerSize,
});

/** An answer read with the same key, while its time to live lasts. */
export const cached = (key: string) => answers.get(key);

/** Keeps an answer for `ttlMs`; one larger than the whole bound is not kept. */
export const remember = (key: string, answer: Answer, ttlMs: number) => {
  answers.set(key, answer, ttlMs);
};
