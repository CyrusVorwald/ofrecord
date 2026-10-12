import { ApiErrorBody, type OperationDefinition, pathFields, unwrapped } from "@ofrecord/schemas";
import { z } from "zod";
import type { Operation } from "./definition.ts";

/**
 * Keys the API adds beside an operation's output (`meta`), and beside an error (`ApiErrorBody`) but
 * the two an output declares as well: `changes`, a process version's, and `checks`, an Evidence
 * item's. No output may declare these.
 */
export const reservedOutputKeys = [
  "meta",
  ...Object.keys(ApiErrorBody.shape).filter((key) => key !== "changes" && key !== "checks"),
];

/** The single operation registry, built once from every group; REST, OpenAPI, and MCP are emitted from it. */
export class Registry {
  private readonly byName = new Map<string, Operation>();

  constructor(operations: readonly Operation[]) {
    for (const op of operations) this.add(op);
  }

  private add(operation: Operation): void {
    if (this.byName.has(operation.name)) {
      throw new Error(`Operation ${operation.name} is registered twice.`);
    }
    // Every input is one flat object (docs/api-surface.md), which is what the emitters bind from.
    if (!(operation.input instanceof z.ZodObject)) {
      throw new Error(`Operation ${operation.name} must take a flat object as its input.`);
    }
    const fields = Object.keys(operation.input.shape);
    // A check in the input's Project reads `project_id` (execute.ts).
    const project = operation.input.shape.project_id as z.ZodType | undefined;
    if (operation.scope === "project" && (!project || unwrapped(project) !== project)) {
      throw new Error(`Operation ${operation.name} checks a project its input does not name.`);
    }
    for (const field of pathFields(operation.path)) {
      if (!fields.includes(field)) {
        throw new Error(
          `Operation ${operation.name} names ${field} in its path but not in its input.`,
        );
      }
    }
    // A query string carries text, so a boolean read from it must accept "true" and "false"
    // (packages/schemas/src/inputs.ts, queryBoolean); z.coerce.boolean() would read "false" as true.
    const shape = operation.input.shape as Record<string, z.ZodType>;
    const boolean = Object.keys(shape).find(
      (f) => unwrapped(shape[f] as z.ZodType) instanceof z.ZodBoolean,
    );
    if (operation.method === "GET" && boolean)
      throw new Error(
        `Operation ${operation.name} reads ${boolean} from the query; use queryBoolean.`,
      );
    const output = operation.output instanceof z.ZodObject ? operation.output.shape : {};
    const reserved = reservedOutputKeys.find((key) => key in output);
    if (reserved)
      throw new Error(`Operation ${operation.name} declares ${reserved}, which the API reserves.`);
    this.byName.set(operation.name, operation);
  }

  get(name: string): Operation | undefined {
    return this.byName.get(name);
  }

  /** The definitions without handlers, for the emitters. */
  definitions(): readonly OperationDefinition[] {
    return [...this.byName.values()].map(({ handler: _h, ...definition }) => definition);
  }
}
