import type { z } from "zod";

/** One registry entry emits a REST route, an OpenAPI operation, and an MCP tool. See docs/api-surface.md. */
export type SafetyTier = 1 | 2 | 3 | 4;

export interface OperationDefinition<
  In extends z.ZodType = z.ZodType,
  Out extends z.ZodType = z.ZodType,
> {
  name: string;
  group: string;
  tier: SafetyTier;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  input: In;
  output: Out;
  permissions: readonly string[];
  confirmation?: string;
  phase: 1 | 2 | 3;
  description: string;
}
