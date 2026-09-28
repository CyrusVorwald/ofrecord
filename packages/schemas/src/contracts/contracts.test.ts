import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import { commandBodies } from "../commands.ts";
import type { ApiErrorBody, ConflictError, ErrorBody, ErrorCode, Meta } from "../envelope.ts";
import { pathFields } from "../registry.ts";
import { listCases } from "./cases.ts";
import { commandContracts, decide } from "./commands.ts";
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
        ...new Set([
          ...(c.name === "start-case"
            ? ["project_id"]
            : ["project_id", "case_id", "expected_version"]),
          ...Object.keys(body.shape),
        ]),
      ]);
    }
  });

  it("keep literal types for clients", () => {
    expectTypeOf(decide.name).toEqualTypeOf<"decide">();
    expectTypeOf(decide.path).toEqualTypeOf<"/projects/{project_id}/cases/{case_id}/decide">();
    expectTypeOf<z.input<typeof decide.input>>().toMatchTypeOf<{
      project_id: string;
      case_id: string;
      requirement_id: string;
      outcome: string;
    }>();
  });

  it("type the envelope a client reads: the error body, its details, and `meta`", () => {
    expectTypeOf<ErrorBody["error"]>().toEqualTypeOf<{
      code: ErrorCode;
      message: string;
      request_id: string | null;
    }>();
    expectTypeOf<ConflictError["current"]>().toMatchTypeOf<{ case: { id: string } } | undefined>();
    expectTypeOf<ConflictError["changes"]>().toEqualTypeOf<string[] | undefined>();
    expectTypeOf<ApiErrorBody>().toHaveProperty("refusal");
    expectTypeOf<ApiErrorBody>().toHaveProperty("issues");
    expectTypeOf<Meta["organization_id"]>().toEqualTypeOf<string>();
  });

  it("type a list's `limit` as a number or its digits, as a query string carries it", () => {
    expectTypeOf<z.input<typeof listCases.input>["limit"]>().toEqualTypeOf<
      number | string | undefined
    >();
    expect(listCases.input.shape.limit.parse("20")).toBe(20);
    expect(listCases.input.shape.limit.parse(20)).toBe(20);
    expect(listCases.input.shape.limit.parse(undefined)).toBe(50);
  });
});
