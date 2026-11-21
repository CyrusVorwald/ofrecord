import { describe, expect, it } from "vitest";
import { tooManyRequests } from "../errors.ts";
import { retryOf } from "./retry.ts";

describe("retryOf", () => {
  it("tries a limit again once its wait is over, never ending the job at its first try", () => {
    const now = new Date(Date.UTC(2026, 10, 20));
    const limited = tooManyRequests("Too many at once.", 20_000);
    expect(retryOf(limited, now)).toEqual({
      final: false,
      notBefore: new Date(now.getTime() + 20_000),
    });
  });
});
