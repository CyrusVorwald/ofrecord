import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import { commandBodies } from "../commands.ts";
import { pathFields } from "../registry.ts";
import { listCases } from "./cases.ts";
import { addRequirement, commandContracts } from "./commands.ts";
import { contracts } from "./index.ts";

describe("contracts", () => {
  it("name each operation once, and every path field is an input field", () => {
    const names = contracts.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of contracts) {
      const fields = Object.keys((c.input as z.ZodObject).shape);
      expect(
        pathFields(c.path).filter((f) => !fields.includes(f)),
        c.name,
      ).toEqual([]);
    }
  });

  it("bind every command to its body in commandBodies, beside the Case's path fields", () => {
    expect(commandContracts.map((c) => c.name).sort()).toEqual(Object.keys(commandBodies).sort());
    for (const c of commandContracts) {
      const body = commandBodies[c.name];
      const fields = Object.keys(c.input.shape);
      expect(fields, c.name).toEqual([
        ...(c.name === "start-case"
          ? ["project_id"]
          : ["project_id", "case_id", "expected_version"]),
        ...Object.keys(body.shape),
      ]);
    }
  });

  it("refuse an add-requirement that names a requirement and gives one too", () => {
    const result = addRequirement.input.safeParse({
      project_id: "0190a000-0000-7000-8000-000000000001",
      case_id: "0190a000-0000-7000-8000-000000000002",
      reason: "Needed.",
      requirement_id: "security",
      requirement: {
        id: "security",
        name: "Security review",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Legal" },
      },
    });
    expect(result.error?.issues[0]?.message).toBe("Give requirement_id or requirement, not both.");
  });

  it("type a list's `limit` as a number or its digits, as a query string carries it", () => {
    expectTypeOf<z.input<typeof listCases.input>["limit"]>().toEqualTypeOf<
      number | string | undefined
    >();
    expect(listCases.input.shape.limit.parse("20")).toBe(20);
    expect(listCases.input.shape.limit.parse(20)).toBe(20);
    expect(listCases.input.shape.limit.parse(undefined)).toBe(50);
    expect(listCases.input.shape.limit.safeParse(0).success).toBe(false);
    expect(listCases.input.shape.limit.safeParse(201).success).toBe(false);
  });
});
