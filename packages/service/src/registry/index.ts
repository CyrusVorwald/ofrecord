import { type OperationDefinition, pathFields } from "@ofrecord/schemas";
import { z } from "zod";
import type { Operation } from "./definition.ts";

export type {
  ActingActor,
  CallerContext,
  Operation,
  OperationContext,
  ServiceDefaults,
} from "./definition.ts";
export { defineOperation } from "./definition.ts";

/** The single operation registry, built once from every group; REST, OpenAPI, and MCP are emitted from it. */
export class Registry {
  private readonly byName = new Map<string, Operation>();

  constructor(operations: readonly Operation[]) {
    for (const op of operations) this.add(op);
  }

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
    return this.list().map(({ handler: _h, status: _s, ...definition }) => definition);
  }
}
