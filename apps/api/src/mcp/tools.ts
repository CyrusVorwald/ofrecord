import { Drafted, type OperationDefinition, reachesOutsideAlways } from "@ofrecord/schemas";
import { z } from "zod";

/**
 * The MCP tool list, generated from the registry as the REST router and the OpenAPI document are
 * (docs/api-surface.md, One registry, three outputs, and MCP): every operation is one tool under
 * its registry name, and no tool is written by hand. A tool's input schema is its contract's input,
 * strict (`additionalProperties: false`); its output schema is its contract's output, and a write's
 * also the Draft it may answer instead (ADR 0017, section 8), so a client that validates
 * structured results accepts both.
 */
export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: ObjectSchema;
  outputSchema: ObjectSchema;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

type JsonObject = { [key: string]: unknown };
/** MCP asks every tool schema's root to be an object. */
type ObjectSchema = JsonObject & { type: "object" };

const asJson = (schema: z.ZodType, io: "input" | "output") =>
  z.toJSONSchema(schema, { io, target: "draft-2020-12", unrepresentable: "any" }) as JsonObject;

/** A schema's body without its dialect and definitions, which the tool's root holds once. */
function part(schema: JsonObject): { body: JsonObject; defs: JsonObject } {
  const { $schema: _, $defs, ...body } = schema;
  return { body, defs: ($defs as JsonObject | undefined) ?? {} };
}

/**
 * MCP asks an output schema whose root is an object: a contract output that is a named component
 * (`$ref`) or a write's either-or is wrapped in one, its definitions kept at the root so every
 * `$ref` still resolves.
 */
function outputSchemaOf(op: OperationDefinition): ObjectSchema {
  const shapes = [asJson(op.output, "output"), ...(op.kind === "read" ? [] : [drafted])].map(part);
  const defs = Object.assign({}, ...shapes.map((s) => s.defs));
  const [only] = shapes;
  if (shapes.length === 1 && only?.body.type === "object") {
    return {
      ...only.body,
      type: "object",
      ...(Object.keys(defs).length > 0 ? { $defs: defs } : {}),
    };
  }
  return {
    type: "object",
    anyOf: shapes.map((s) => s.body),
    ...(Object.keys(defs).length > 0 ? { $defs: defs } : {}),
  };
}

const drafted = asJson(Drafted, "output");

/** "list-cases" reads "List cases": the tool's title, as a client shows it in a permission prompt. */
export const titleOf = (name: string): string => {
  const words = name.replaceAll("-", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/** One operation as a tool: its name, title, description, schemas, and honest annotations. */
export function toolOf(op: OperationDefinition): Tool {
  const title = titleOf(op.name);
  const read = op.kind === "read";
  return {
    name: op.name,
    title,
    description: op.description,
    inputSchema: withDefs(asJson(op.input, "input")),
    outputSchema: outputSchemaOf(op),
    annotations: {
      title,
      // A read changes nothing; every write does, tier 1 writes included, so none of them says it reads.
      readOnlyHint: read,
      // Only the operations that end or remove something (docs/api-surface.md, Safety tiers), not every write.
      destructiveHint: !read && op.destructive === true,
      idempotentHint: read || op.idempotent === true,
      // A tool whose act reaches someone or something outside the Organization says so, as its
      // contract's sensitivity names it (parity P-0b); every other one works inside the Organization.
      openWorldHint: reachesOutsideAlways(op),
    },
  };
}

/** A schema with its dialect removed: MCP's default dialect is JSON Schema 2020-12 already. */
function withDefs(schema: JsonObject): ObjectSchema {
  const { $schema: _, ...rest } = schema;
  // Every contract input is one flat strict object (docs/api-surface.md), which the registry holds.
  return { ...rest, type: "object" };
}

/** The registry's operations as tools, in registry order, with each alias pointing at its operation. */
export function toolsOf(ops: readonly OperationDefinition[]) {
  const tools = ops.map(toolOf);
  const byName = new Map<string, OperationDefinition>();
  const aliases = new Map<string, OperationDefinition>();
  for (const op of ops) {
    byName.set(op.name, op);
    for (const alias of op.aliases ?? []) aliases.set(alias, op);
  }
  return {
    tools,
    /** The operation a tool name calls, and whether it was called by an old name; a Map, so `__proto__` is just a name. */
    resolve(name: string): { op: OperationDefinition; alias: string | null } | null {
      const op = byName.get(name);
      if (op) return { op, alias: null };
      const aliased = aliases.get(name);
      return aliased ? { op: aliased, alias: name } : null;
    },
  };
}
