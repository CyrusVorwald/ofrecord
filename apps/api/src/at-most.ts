/**
 * How many uploads one kind of route reads at once in this process: /verify's checks, and the
 * emailed pages' posts with files (quality api D-9). A /verify check holds its file in memory; an
 * emailed post holds a few buffers of its file as it streams to storage (multipart.ts).
 */
export const UPLOADS_AT_ONCE = 4;

/**
 * A bound on work of one kind running at once in this process: the function it returns runs
 * `work` if fewer than `n` run now, else answers `busy` without running it.
 */
export function atMost(n: number) {
  let running = 0;
  return async <T>(work: () => Promise<T>): Promise<T | "busy"> => {
    if (running >= n) return "busy";
    running += 1;
    try {
      return await work();
    } finally {
      running -= 1;
    }
  };
}

/**
 * A bound on work of one kind running at once in this process that waits rather than refuses: the
 * function it returns runs `work` once fewer than `n` run, in the order asked.
 */
export function inTurn(n: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (running >= n) await new Promise<void>((go) => waiting.push(go));
    else running += 1;
    try {
      return await work();
    } finally {
      // The place passes straight to the next in line, so `running` counts it throughout.
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}
