import { type OperationDefinition, pathFields } from "@ofrecord/schemas";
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
    const shape =
      (
        operation.input as {
          shape?: Record<string, unknown>;
          def?: { innerType?: { shape?: Record<string, unknown> } };
        }
      ).shape ??
      (operation.input as { def?: { innerType?: { shape?: Record<string, unknown> } } }).def
        ?.innerType?.shape ??
      {};
    for (const field of pathFields(operation.path)) {
      if (!(field in shape)) {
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
