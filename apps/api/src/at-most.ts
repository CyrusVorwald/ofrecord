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

/** The work was not run: the caller gave up while it waited for its turn. */
export class TurnSkipped extends Error {
  constructor() {
    super("The work was given up before its turn came.");
  }
}

/**
 * A bound on work of one kind running at once in this process that waits rather than refuses: the
 * function it returns runs `work` once fewer than `n` run, in the order asked. Work given `signal`
 * is dropped from the line if the signal aborts first, rejecting with `TurnSkipped`.
 *
 * With `spare`, work may also borrow past `n` while `spare()` counts, less what is already
 * borrowed, at least `keep` free: so idle room is used, and a borrower never runs while what it
 * borrows from is short.
 */
export function inTurn(n: number, borrowing?: { spare: () => number; keep: number }) {
  let running = 0;
  let borrowed = 0;
  type Place = "share" | "borrowed";
  const waiting: { go: (place: Place) => void }[] = [];
  const canBorrow = () => borrowing !== undefined && borrowing.spare() - borrowed >= borrowing.keep;
  return async <T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (signal?.aborted) throw new TurnSkipped();
    let place: Place;
    if (running < n) {
      running += 1;
      place = "share";
    } else if (canBorrow()) {
      borrowed += 1;
      place = "borrowed";
    } else {
      place = await new Promise<Place>((go, skip) => {
        const giveUp = () => {
          const at = waiting.indexOf(waiter);
          if (at < 0) return;
          waiting.splice(at, 1);
          skip(new TurnSkipped());
        };
        const waiter = {
          go: (given: Place) => {
            signal?.removeEventListener("abort", giveUp);
            go(given);
          },
        };
        waiting.push(waiter);
        signal?.addEventListener("abort", giveUp, { once: true });
      });
    }
    try {
      return await work();
    } finally {
      if (place === "share") {
        // The place passes straight to the next in line, so `running` counts it throughout.
        const next = waiting.shift();
        if (next) next.go("share");
        else running -= 1;
      } else borrowed -= 1;
      while (waiting.length > 0 && canBorrow()) {
        borrowed += 1;
        waiting.shift()?.go("borrowed");
      }
    }
  };
}
