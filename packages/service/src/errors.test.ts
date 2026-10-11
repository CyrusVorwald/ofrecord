import { describe, expect, it } from "vitest";
import { z } from "zod";
import { invalidRequest } from "./errors.ts";

const refusal = (schema: z.ZodType, input: unknown) => {
  const parsed = schema.safeParse(input);
  if (parsed.success) throw new Error("The input parsed.");
  return invalidRequest(parsed.error);
};

/** A field a contract does not name is refused at its path, and the message names it (ADR 0019). */
describe("invalidRequest", () => {
  const Decide = z.strictObject({
    outcome: z.string(),
    asks: z.array(z.strictObject({ about: z.string() })).optional(),
  });

  it("names one field the request should not have", () => {
    const error = refusal(Decide, { outcome: "Approve", onBehalfOf: "x" });
    expect(error.status).toBe(400);
    expect(error.message).toBe("This request has a field OfRecord does not accept: onBehalfOf.");
    expect(error.details.issues).toEqual([
      { path: ["onBehalfOf"], message: "OfRecord does not know this field." },
    ]);
  });

  it("names several, nested ones by their path, beside the other problems", () => {
    const error = refusal(Decide, { a: 1, b: 2, asks: [{ about: "x", note: "y" }] });
    expect(error.message).toBe(
      "This request has fields OfRecord does not accept: asks.0.note, a, b.",
    );
    expect(error.details.issues).toContainEqual({
      path: ["outcome"],
      message: "Invalid input: expected string, received undefined",
    });
    expect(error.details.issues).toContainEqual({
      path: ["asks", 0, "note"],
      message: "OfRecord does not know this field.",
    });
  });

  it("keeps a contract's own reason for refusing a field", () => {
    const Preferences = z.strictObject(
      { mentioned: z.string().optional() },
      {
        error: (issue) => (issue.code === "unrecognized_keys" ? "Always sent at once." : undefined),
      },
    );
    const error = refusal(Preferences, { assigned: "off" });
    expect(error.message).toBe("The request is not valid.");
    expect(error.details.issues).toEqual([{ path: ["assigned"], message: "Always sent at once." }]);
  });
});
