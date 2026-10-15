import type { Clock } from "@ofrecord/ports";

/**
 * The server's clock (docs/deployment-profiles.md, Clock): the database's time, carried forward by
 * this process's monotonic clock between checks, so the record's times agree with the database's
 * own `now()` and a step in this host's wall clock (an NTP correction, a resumed VM, a clock set
 * hours ahead) never dates an entry in the future or the past. Wave 5 quality found a process
 * 6 hours ahead wrote decisions 6 hours in the future (X-N2). The dev profile may add a deliberate
 * shift, to watch deadlines and reminders fall due without waiting.
 */
export interface ProcessClock extends Clock {
  /** Sets what the clock reads at the monotonic instant `mono` (`performance.now()`). */
  anchor(wallMs: number, mono: number): void;
  /** The dev profile's shift, milliseconds; 0 in every other profile. */
  shiftMs: number;
}

export function processClock(initialShiftMs = 0): ProcessClock {
  let anchorWall = Date.now();
  let anchorMono = performance.now();
  let shift = initialShiftMs;
  return {
    get shiftMs() {
      return shift;
    },
    set shiftMs(ms: number) {
      shift = ms;
    },
    now: () => new Date(anchorWall + (performance.now() - anchorMono) + shift),
    anchor(wallMs, mono) {
      anchorWall = wallMs;
      anchorMono = mono;
    },
  };
}

export interface ClockState {
  /** How far this host's wall clock is from the database's, ms, positive when ahead; null before a check. */
  offsetMs: number | null;
  checkedAt: Date | null;
}

/**
 * Reads the database's time every `everyMs` and anchors the clock to it, compensating half the
 * round trip, as an NTP client does. Logs once when this host's wall clock drifts past `warnMs` from
 * the database's, and once when it comes back, so an operator learns of it; a failed read keeps
 * the last anchor.
 */
export function watchClock(
  clock: ProcessClock,
  databaseTime: () => Promise<Date>,
  options: { everyMs?: number; warnMs?: number; log?: (line: string) => void } = {},
) {
  const everyMs = options.everyMs ?? 30_000;
  const warnMs = options.warnMs ?? 2_000;
  const log = options.log ?? ((line: string) => console.warn(line));
  const state: ClockState = { offsetMs: null, checkedAt: null };
  let warned = false;
  const check = async () => {
    const before = performance.now();
    const at = await databaseTime();
    const after = performance.now();
    const mid = (before + after) / 2;
    clock.anchor(at.getTime(), mid);
    const offset = Date.now() - (after - mid) - at.getTime();
    state.offsetMs = Math.round(offset);
    state.checkedAt = new Date(at.getTime());
    const far = Math.abs(offset) > warnMs;
    if (far !== warned) {
      warned = far;
      log(
        JSON.stringify({
          event: far ? "clock.drift" : "clock.agrees",
          offset_ms: state.offsetMs,
          message: far
            ? "This host's clock disagrees with the database's; times are recorded by the database's."
            : "This host's clock agrees with the database's again.",
        }),
      );
    }
  };
  const tick = () =>
    check().catch((error) => log(JSON.stringify({ event: "clock.unread", error: String(error) })));
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return {
    /** The first check, which the server awaits before it serves. */
    ready: tick(),
    state: (): ClockState => ({ ...state }),
    stop: () => clearInterval(timer),
  };
}

/** A shift as the dev profile takes it: `6h`, `-2d`, `+90m`, `30s`, or milliseconds. */
export function parseShift(text: string): number {
  const m = /^([+-]?\d+(?:\.\d+)?)(ms|s|m|h|d)?$/.exec(text.trim());
  if (!m) throw new Error(`"${text}" is not a clock shift, such as 6h, -2d, or 90m.`);
  const unit = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] ?? "ms"] ?? 1;
  return Math.round(Number(m[1]) * unit);
}

/** The clock shift a profile starts with: the dev profile's `OFRECORD_DEV_CLOCK_SHIFT`, refused elsewhere. */
export function startingShift(setting: string | undefined, dev: boolean): number {
  if (setting === undefined) return 0;
  if (!dev) throw new Error("OFRECORD_DEV_CLOCK_SHIFT is for the dev profile only.");
  return parseShift(setting);
}
