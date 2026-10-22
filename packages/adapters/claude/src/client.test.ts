import type Anthropic from "@anthropic-ai/sdk";
import { APIConnectionTimeoutError, APIUserAbortError } from "@anthropic-ai/sdk";
import { PortError } from "@ofrecord/ports";
import { describe, expect, it } from "vitest";
import { deadlineOf, within } from "./client.ts";

const keyed = async () => ({ api: {} as Anthropic, drop: () => undefined });
const malformed = () => new PortError("provider_error", "The Claude API answered no message.");

describe("a call within its deadline", () => {
  it("answers the SDK's own timeout and its abort as timeout, whichever timer fires first", async () => {
    for (const thrown of [new APIConnectionTimeoutError(), new APIUserAbortError()]) {
      const error = await within(keyed, deadlineOf(5000), "answer", malformed, async () => {
        throw thrown;
      }).catch((e) => e);
      expect(error).toMatchObject({ code: "timeout" });
      expect(error.message).toBe("The Claude API did not answer within 5000 ms.");
    }
  });

  it("answers a rejection with no error at all as provider_error, never a TypeError", async () => {
    const error = await within(keyed, deadlineOf(5000), "answer", malformed, () =>
      Promise.reject(undefined),
    ).catch((e) => e);
    expect(error).toMatchObject({ code: "provider_error" });
  });
});
