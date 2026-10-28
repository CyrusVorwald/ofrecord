import { describe, expect, it } from "vitest";
import { z } from "zod";
import { plainParse } from "./contract-issues.ts";

/** The message the server's parse gives the first problem with `input`. */
const said = (schema: z.ZodType, input: unknown) => {
  const parsed = schema.safeParse(input, plainParse);
  return parsed.success ? undefined : parsed.error.issues[0]?.message;
};

describe("a contract's input read in plain language", () => {
  it("names a value of the wrong type, missing, out of bounds, not among the options, or in the wrong format", () => {
    const cases: [z.ZodType, unknown, string][] = [
      [z.number().int(), 1.5, "Enter a whole number."],
      [z.number(), "5", "Enter a number."],
      [z.string(), 5, "Enter text."],
      [z.object({ name: z.string() }), {}, "Enter a value."],
      [z.boolean(), "yes", "This value has the wrong type."],
      [z.string().min(1), "", "Enter a value."],
      [z.string().min(2), "a", "Enter at least 2 characters."],
      [z.string().max(3), "abcd", "Enter at most 3 characters."],
      [z.number().max(200), 201, "Enter a number of at most 200."],
      [z.number().min(1), 0, "Enter a number of at least 1."],
      [z.array(z.string()).min(1), [], "Choose at least 1."],
      [z.array(z.string()).max(1), ["a", "b"], "Choose at most 1."],
      [z.enum(["created", "updated"]), "nope", "Choose one of the options."],
      [z.literal("only"), "other", "Choose one of the options."],
      [z.email(), "nobody", "Enter an email address."],
      [z.string().regex(/^a/), "b", "Enter it in the right format."],
    ];
    for (const [schema, input, message] of cases)
      expect(said(schema, input), message).toBe(message);
  });

  it("keeps a contract's own sentence where it names one", () => {
    expect(said(z.string().max(3, "A code is at most 3 characters."), "abcd")).toBe(
      "A code is at most 3 characters.",
    );
  });
});
