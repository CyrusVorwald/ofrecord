import { type OperationDefinition, pathFields } from "@ofrecord/schemas";
import { z } from "zod";
import type { Operation } from "./definition.ts";

/** Keys the API adds beside an operation's output or an error, so no output may declare them. */
export const reservedOutputKeys = [
  "meta",
  "error",
  "issues",
  "refusal",
  "current",
  "report",
] as const;

/** A field's schema once optional, default, and nullable wrappers are removed. */
export function unwrapped(schema: z.ZodType): z.ZodType {
  let s: z.ZodType = schema;
  while (s instanceof z.ZodOptional || s instanceof z.ZodDefault || s instanceof z.ZodNullable) {
    s = (s as z.ZodOptional<z.ZodType>).unwrap();
  }
  return s;
}

export type {
  ActingActor,
  CallerContext,
  Operation,
  OperationContext,
  ServiceDefaults,
  ServiceDeps,
} from "./definition.ts";

/** The single operation registry, built once from every group; REST, OpenAPI, and MCP are emitted from it. */
export class Registry {
  private readonly byName = new Map<string, Operation>();

  constructor(operations: readonly Operation[]) {
    for (const op of operations) this.add(op);
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  add(operation: Operation): void {
    if (this.byName.has(operation.name)) {
      throw new Error(`Operation ${operation.name} is registered twice.`);
    }
    // Every input is one flat object (docs/api-surface.md), which is what the emitters bind from.
    if (!(operation.input instanceof z.ZodObject)) {
      throw new Error(`Operation ${operation.name} must take a flat object as its input.`);
    }
    const fields = Object.keys(operation.input.shape);
    for (const field of pathFields(operation.path)) {
      if (!fields.includes(field)) {
        throw new Error(
          `Operation ${operation.name} names ${field} in its path but not in its input.`,
        );
      }
    }
    // A query string carries text, so a boolean read from it must accept "true" and "false"
    // (packages/schemas/src/inputs.ts, queryBoolean); z.coerce.boolean() would read "false" as true.
    if (operation.method === "GET") {
      for (const [field, schema] of Object.entries(operation.input.shape)) {
        if (unwrapped(schema as z.ZodType) instanceof z.ZodBoolean) {
          throw new Error(
            `Operation ${operation.name} reads ${field} from the query; use queryBoolean.`,
          );
        }
      }
    }
    if (operation.output instanceof z.ZodObject) {
      for (const key of reservedOutputKeys) {
        if (key in operation.output.shape) {
          throw new Error(`Operation ${operation.name} declares ${key}, which the API reserves.`);
        }
      }
    }
    this.byName.set(operation.name, operation);
  }

  get(name: string): Operation | undefined {
    return this.byName.get(name);
  }

  list(): readonly Operation[] {
    return [...this.byName.values()];
  }

  /** The definitions without handlers, for the emitters. */
  definitions(): readonly OperationDefinition[] {
    return this.list().map(({ handler: _h, ...definition }) => definition);
  }
}
