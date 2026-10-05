import { PortError } from "@ofrecord/ports";
import { describe, expect, it } from "vitest";
import { translateSource } from "./sources.ts";

describe("a source's port error as the service answers it", () => {
  it.each<[PortError["code"], string, string]>([
    ["not_found", "refused", "That item is no longer in the source."],
    ["version_changed", "refused", "The item changed since that version. Pick it again."],
    ["invalid_item", "invalid", "That item id is not valid."],
    ["invalid_input", "invalid", "That page size or cursor is not valid."],
    ["provider_error", "unavailable", "The document source is not available."],
  ])("%s answers %s", (code, answer, message) => {
    const error = translateSource(new PortError(code, "from the port"));
    expect(error.code).toBe(answer);
    expect(error.message).toBe(message);
  });

  it("names the refusal a missing or changed item gives", () => {
    expect(translateSource(new PortError("not_found", "")).details.refusal).toEqual({
      code: "source-missing",
      message: "That item is no longer in the source.",
    });
    expect(translateSource(new PortError("version_changed", "")).details.refusal).toMatchObject({
      code: "source-changed",
    });
  });

  it("rethrows an error that is not a port's", () => {
    const e = new Error("boom");
    expect(() => translateSource(e)).toThrow(e);
  });
});
