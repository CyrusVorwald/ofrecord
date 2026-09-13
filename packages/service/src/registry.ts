import type { OperationDefinition } from "@ofrecord/schemas";

/** The single operation registry. REST routes, OpenAPI, and MCP tools are emitted from this list. */
const operations: OperationDefinition[] = [];

export function registerOperation(definition: OperationDefinition): void {
  if (operations.some((o) => o.name === definition.name)) {
    throw new Error(`operation already registered: ${definition.name}`);
  }
  operations.push(definition);
}

export function listOperations(): readonly OperationDefinition[] {
  return operations;
}
