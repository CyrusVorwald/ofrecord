import { ServiceError } from "@ofrecord/service";
import { describe, expect, it, vi } from "vitest";
import { logFailure } from "./caller.ts";

/** What the process log keeps of a failure (exploratory F15): a busy database is one line. */
describe("logging a failure", () => {
  const log = () => ({ warn: vi.fn(), error: vi.fn() });

  it("writes a busy database as one line with no stack, and nothing of a refusal", () => {
    const l = log();
    logFailure("assistant turn t1", new ServiceError("unavailable", "OfRecord is busy."), l);
    expect(l.error).not.toHaveBeenCalled();
    expect(l.warn).toHaveBeenCalledWith("assistant turn t1 unavailable: OfRecord is busy.");
    logFailure("r1", new ServiceError("not_found", "That case was not found."), l);
    expect(l.warn).toHaveBeenCalledTimes(1);
  });

  it("writes a fault with its stack", () => {
    const l = log();
    const fault = new Error("boom");
    logFailure("r2", fault, l);
    expect(l.error).toHaveBeenCalledWith("r2", fault);
  });
});
