import type { Clock } from "../clock.ts";

/** A clock that moves only when a test moves it. */
export interface FakeClock extends Clock {
  advance(ms: number): void;
  set(d: Date): void;
}

export function fakeClock(start = new Date(Date.UTC(2026, 0, 1))): FakeClock {
  let t = start.getTime();
  return {
    now: () => new Date(t),
    advance: (ms) => {
      t += ms;
    },
    set: (d) => {
      t = d.getTime();
    },
  };
}
