import { describe, expect, it } from "vitest";
import type { Clock } from "../clock.ts";

export function clockContract(name: string, make: () => Clock) {
  describe(`${name} clock contract`, () => {
    it("reads the current time and never goes backwards", () => {
      const clock = make();
      const a = clock.now();
      const b = clock.now();
      expect(Math.abs(a.getTime() - Date.now())).toBeLessThan(5_000);
      expect(b.getTime()).toBeGreaterThanOrEqual(a.getTime());
    });
  });
}
