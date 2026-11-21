import { PortError } from "@ofrecord/ports";
import { editDistance, fieldsAt, nearestField } from "@ofrecord/schemas/field-names";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { failure } from "./assistant/turn.ts";
import { translateSource } from "./documents/sources.ts";
import { busyDatabase, invalidRequest, isServiceError, plainParse } from "./errors.ts";

const refusal = (schema: z.ZodType, input: unknown) => {
  const parsed = schema.safeParse(input, plainParse);
  if (parsed.success) throw new Error("The input parsed.");
  return invalidRequest(parsed.error, schema);
};

/** A field a contract does not name is refused at its path, and the message names it (ADR 0015). */
describe("invalidRequest", () => {
  const Decide = z.strictObject({
    outcome: z.string(),
    on_behalf_of: z.string().optional(),
    asks: z.array(z.strictObject({ about: z.string() })).optional(),
  });

  it("names one field the request should not have, and the one it most likely meant", () => {
    const error = refusal(Decide, { outcome: "Approve", on_behalf_ofx: "x" });
    expect(error.status).toBe(400);
    expect(error.message).toBe(
      "This request has a field OfRecord does not accept: on_behalf_ofx. Did you mean on_behalf_of?",
    );
    expect(error.details.issues).toEqual([
      {
        path: ["on_behalf_ofx"],
        message: "OfRecord does not know this field. Did you mean on_behalf_of?",
        code: "unknown_field",
      },
    ]);
  });

  it("names several, nested ones by their path, beside the other problems, each with its code", () => {
    const error = refusal(Decide, { a: 1, b: 2, outcome: 7, asks: [{ about: "x", abuot: "y" }] });
    expect(error.message).toBe(
      "This request has fields OfRecord does not accept: asks.0.abuot, a, b.",
    );
    expect(error.details.issues).toContainEqual({
      path: ["outcome"],
      message: "Enter text.",
      code: "invalid_value",
    });
    expect(error.details.issues).toContainEqual({
      path: ["asks", 0, "abuot"],
      message: "OfRecord does not know this field. Did you mean about?",
      code: "unknown_field",
    });
    expect(error.details.issues).toContainEqual({
      path: ["a"],
      message: "OfRecord does not know this field.",
      code: "unknown_field",
    });
  });

  it("tells a missing field from a wrong one", () => {
    const error = refusal(Decide, {});
    expect(error.details.issues).toEqual([
      { path: ["outcome"], message: "Enter a value.", code: "missing_field" },
    ]);
  });

  it("keeps a contract's own reason for refusing a field, and still names the field", () => {
    const Preferences = z.strictObject(
      { mentioned: z.string().optional() },
      {
        error: (issue) => (issue.code === "unrecognized_keys" ? "Always sent at once." : undefined),
      },
    );
    const error = refusal(Preferences, { assigned: "off" });
    expect(error.message).toBe("This request has a field OfRecord does not accept: assigned.");
    expect(error.details.issues).toEqual([
      { path: ["assigned"], message: "Always sent at once.", code: "unknown_field" },
    ]);
  });
});

describe("the field a misspelled one meant", () => {
  it("counts edits", () => {
    expect(editDistance("on_behalf_ofx", "on_behalf_of")).toBe(1);
    expect(editDistance("abuot", "about")).toBe(2);
    expect(editDistance("", "abc")).toBe(3);
  });

  it("suggests the nearest within two edits, and nothing further", () => {
    expect(nearestField("outcom", ["outcome", "reason"])).toBe("outcome");
    expect(nearestField("colour", ["color", "amount"])).toBe("color");
    expect(nearestField("vendor", ["amount", "reason"])).toBeUndefined();
  });

  it("reads the fields where the path leads, through lists, wrappers, and pipes", () => {
    const Input = z.strictObject({
      asks: z.array(z.strictObject({ about: z.string() })).optional(),
      nested: z.lazy(() => z.strictObject({ inner: z.string() })).nullable(),
      piped: z.strictObject({ x: z.string() }).transform((v) => v.x),
    });
    expect(fieldsAt(Input, [])).toEqual(["asks", "nested", "piped"]);
    expect(fieldsAt(Input, ["asks", 0])).toEqual(["about"]);
    expect(fieldsAt(Input, ["nested"])).toEqual(["inner"]);
    expect(fieldsAt(Input, ["piped"])).toEqual(["x"]);
    expect(fieldsAt(Input, ["nowhere"])).toEqual([]);
  });
});

/** A 503 carries the wait it knows, and never a guessed one (quality schemas PR 7). */
describe("the wait a 503 carries", () => {
  it("is a second for a busy database, as whileBusy's own last wait", () => {
    expect(busyDatabase({ cause: { code: "55P03" } })?.retryAfterMs).toBe(1000);
  });

  it("is a provider's own Retry-After when it named one, and none when it did not", () => {
    const named = new PortError("provider_error", "Away.", { retryAfterMs: 20_000 });
    const unnamed = new PortError("provider_error", "Away.");
    expect(translateSource(named)).toMatchObject({ code: "unavailable", retryAfterMs: 20_000 });
    expect(translateSource(unnamed).retryAfterMs).toBeUndefined();
    const caught = (run: () => never) => {
      try {
        run();
      } catch (error) {
        return isServiceError(error) ? error : undefined;
      }
    };
    expect(caught(() => failure(named))).toMatchObject({
      code: "unavailable",
      retryAfterMs: 20_000,
    });
    expect(caught(() => failure(unnamed))?.retryAfterMs).toBeUndefined();
  });
});
