import type { Env, Hono } from "hono";
import { z } from "zod";
import { type ProcessClock, parseShift } from "./clock.ts";

/** The dev profile's clock control (docs/deployment-profiles.md, Clock). */
export const DEV_CLOCK_PATH = "/dev-clock";

/**
 * Reads and shifts the dev profile's clock, so deadlines, reminders, and expiries fall due without
 * waiting, in place of a preload that replaced `Date` in the whole process (which also broke
 * sign-in, whose tokens are checked against the real time). Only the clock port moves: the
 * service, the worker, and the record follow it; the database's own `now()` and the identity
 * provider do not. `GET` answers the clock; `POST` with `{"shift": "6h"}` (or `-2d`, `90m`, `0`)
 * sets the shift from the real time. Served by the dev profile alone.
 */
const ShiftBody = z.object({ shift: z.union([z.string(), z.number()]).transform(String) });

export function bindDevClock(app: Hono<Env>, clock: ProcessClock): void {
  const answer = () => ({ now: clock.now().toISOString(), shift_ms: clock.shiftMs });
  app.get(DEV_CLOCK_PATH, (c) => c.json(answer()));
  app.post(DEV_CLOCK_PATH, async (c) => {
    const body = ShiftBody.safeParse(await c.req.json().catch(() => null));
    try {
      clock.shiftMs = parseShift(body.success ? body.data.shift : "");
    } catch (error) {
      return c.json({ error: { code: "invalid", message: (error as Error).message } }, 400);
    }
    console.log(JSON.stringify({ event: "clock.shifted", shift_ms: clock.shiftMs }));
    return c.json(answer());
  });
}
